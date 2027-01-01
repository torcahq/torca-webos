/**
 * One `torca.cloud/1` call, from Web Request to Web Response (the route handlers in src/app/connect/v1/ only call
 * this). Order, as the protocol's "Writing another receiver" says:
 *
 *   token shape (401, before any database call) → body read with a byte cap (413) → JSON (400)
 *   → version (426) → token in the database, every call, no cache (401) → 240 calls a minute per token (429)
 *   → message and schema (400), counts and log chunk size (413) → the call itself (409 for another installation or
 *   instance, 503 `unavailable` for a log chunk of a run that is not in this Bridge's copy)
 *
 * Logs one line per call: call, Bridge id, status, reason, counts. Never the token, never a body, never log lines.
 * No Next.js imports.
 */
import { sql } from "drizzle-orm";

import { ingestDb } from "../db/client.ts";
import { bindInstallation, InstallationConflictError, isTokenShape, markUsed, verifyToken, type VerifiedToken } from "../server/tokens.ts";
import { parseJson, readBody } from "./body.ts";
import { type Call, CALLS_PER_MINUTE, checkMessage, checkRecordData, LIMITS, PROTOCOL, PROTOCOLS, Refusal } from "./protocol.ts";
import { pushRules, readSettings } from "../server/settings.ts";
import { bye, type Db, hello, type HelloIn, sync, type SyncIn } from "./store.ts";
import { checkChunkSize, type LogsIn, storeChunk } from "./logs.ts";
import { intervalFor, logTopics } from "../server/watch.ts";
import { helloKeys } from "../server/signing.ts";
import { exchange, type ResultIn, WAITING_INTERVAL_S, withRequests } from "./requests.ts";

export type Deps = { db?: Db; now?: () => Date; log?: (line: Record<string, unknown>) => void };

const HEADERS = { "Cache-Control": "no-store" };
const defaultLog = (line: Record<string, unknown>) => console.info(JSON.stringify({ ingest: true, ...line }));

/** Counts this call against the token's minute; refuses past CALLS_PER_MINUTE. Shared by all server instances. */
async function rateLimit(d: Db, tokenId: string, now: Date) {
  const windowStart = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const r = await d.execute<{ calls: number }>(sql`
    insert into ingest_rate (token_id, window_start, calls) values (${tokenId}, ${windowStart}, 1)
    on conflict (token_id) do update set
      calls = case when ingest_rate.window_start = excluded.window_start then ingest_rate.calls + 1 else 1 end,
      window_start = excluded.window_start
    returning calls`);
  if (r.rows[0].calls > CALLS_PER_MINUTE) {
    const retry = Math.max(1, Math.ceil((windowStart.getTime() + 60_000 - now.getTime()) / 1000));
    throw new Refusal("rate_limited", `more than ${CALLS_PER_MINUTE} calls a minute`, { retry_after_s: retry });
  }
}

function checkVersion(call: Call, m: Record<string, unknown>) {
  const s = m.schema;
  if (typeof s !== "string") throw new Refusal("bad_request", "schema is missing");
  if (s !== PROTOCOL) {
    if (/^torca\.cloud\//.test(s)) throw new Refusal("upgrade_required", `This service speaks ${PROTOCOLS.join(", ")}.`, { protocols: PROTOCOLS });
    throw new Refusal("bad_request", "schema must name torca.cloud");
  }
  if (call === "hello" && Array.isArray(m.protocols) && !m.protocols.some((p) => PROTOCOLS.includes(p as string)))
    throw new Refusal("upgrade_required", `This service speaks ${PROTOCOLS.join(", ")}.`, { protocols: PROTOCOLS });
}

function checkCounts(m: Record<string, unknown>) {
  const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
  if (len(m.records) + len(m.removed) > LIMITS.max_records) throw new Refusal("too_large", `more than ${LIMITS.max_records} records and removals in one sync`);
  if (len(m.events) > LIMITS.max_events) throw new Refusal("too_large", `more than ${LIMITS.max_events} events in one sync`);
}

const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  typeof body === "string"
    ? new Response(body, { status, headers: { ...HEADERS, "Content-Type": "application/json", ...headers } })
    : Response.json(body, { status, headers: { ...HEADERS, ...headers } });

export async function handle(call: Call, req: Request, deps: Deps = {}): Promise<Response> {
  const started = Date.now();
  const log = deps.log ?? defaultLog;
  const now = deps.now?.() ?? new Date();
  let tok: VerifiedToken | null = null;
  let counts: Record<string, unknown> | undefined;
  try {
    const auth = req.headers.get("authorization") ?? "";
    const presented = /^Bearer\s+(\S+)$/i.exec(auth)?.[1];
    if (!isTokenShape(presented)) throw new Refusal("unauthorized", "no valid connection token (Authorization: Bearer torca_c_…)");

    const m = parseJson(await readBody(req));
    checkVersion(call, m);

    const d = deps.db ?? ingestDb();
    const v = await verifyToken(d, presented, now);
    if (!v.ok) throw new Refusal("unauthorized", `the connection token is ${v.reason === "shape" ? "malformed" : v.reason}`);
    tok = v;
    await rateLimit(d, v.id, now);

    if (m.message !== call) throw new Refusal("bad_request", `message must be "${call}" on /connect/v1/${call}`);
    if (call === "sync") checkCounts(m);
    checkMessage(call, m);
    if (call === "logs") checkChunkSize(m as unknown as LogsIn);
    const owner = { orgId: v.orgId, bridgeId: v.bridgeId };
    // the workspace's push interval (Settings → General): named in every answer, and the connector follows it
    const push = call === "bye" || call === "logs" ? null : pushRules(await readSettings(d, v.orgId));
    const every = push?.intervalS ?? 0;

    if (call === "hello") {
      const h = m as unknown as HelloIn & { installation: string };
      try {
        await bindInstallation(d, v.id, h.installation, now);
      } catch (e) {
        if (e instanceof InstallationConflictError) throw new Refusal("other_installation", "this token belongs to another installation; run `torca web connect` with a new token");
        throw e;
      }
      const r = await hello(d, owner, h, now, push!.takeoverS);
      // runs someone watches now: named at once, so a reconnecting connector does not wait one interval for them
      const topics = await logTopics(d, v.bridgeId, now);
      counts = { fresh_epoch: r.fresh, position: r.position, topics: topics.length };
      return done(200, {
        schema: PROTOCOL, message: "hello_answer", protocol: PROTOCOL, bridge_id: v.bridgeId, bridge_name: r.bridgeName, scopes: v.scopes, keys: helloKeys(),
        intervals: { watched_s: intervalFor(every, topics.length > 0), working_s: every, idle_s: every }, limits: LIMITS, position: r.position,
        topics, next_interval_s: intervalFor(every, topics.length > 0), clock: now.toISOString(),
      });
    }
    // sync and bye only on a token a hello has tied to an installation
    if (!v.installationId) throw new Refusal("unauthorized", "say hello first: this connection token is not tied to an installation yet");
    await markUsed(d, v.id, now);
    if (call === "bye") {
      await bye(d, owner, now);
      return done(200, { schema: PROTOCOL, message: "bye_answer" });
    }
    if (call === "logs") {
      const r = await storeChunk(d, owner, m as unknown as LogsIn, now);
      // counts only: never the run's lines
      counts = { lines: r.lines, stored: r.stored, next_offset: r.nextOffset, stop: r.stop };
      return done(200, { schema: PROTOCOL, message: "logs_answer", next_offset: r.stop ? null : r.nextOffset, stop: r.stop });
    }
    const s = m as unknown as SyncIn;
    (s.records ?? []).forEach((r, i) => checkRecordData(r.kind, r.data, `$.records[${i}].data`));
    const r = await sync(d, owner, s, now);
    if (r.resync) {
      // nothing of the call is stored: no results, no requests out
      counts = { ...r.counts, resync: true };
      return done(200, {
        schema: PROTOCOL, message: "sync_answer", position: r.position, requests: [], topics: [], next_interval_s: Math.max(1, intervalFor(every, false)), resync: true, rotate: false,
        clock: now.toISOString(),
      });
    }
    // results in, signed requests out (src/ingest/requests.ts); the texts go out byte for byte as signed
    const q = await exchange(d, owner, (Array.isArray((m as { results?: unknown }).results) ? (m as { results: ResultIn[] }).results : []), now, log);
    const topics = await logTopics(d, v.bridgeId, now);
    counts = { ...r.counts, topics: topics.length, results: q.results, requests: q.signed.length };
    const interval = q.open > 0 ? Math.min(WAITING_INTERVAL_S, intervalFor(every, topics.length > 0)) : intervalFor(every, topics.length > 0);
    return done(200, withRequests({
      schema: PROTOCOL, message: "sync_answer", position: r.position, requests: [], topics, next_interval_s: Math.max(1, interval), resync: false, rotate: false,
      clock: now.toISOString(),
    }, q.signed));
  } catch (e) {
    let refusal: Refusal;
    if (e instanceof Refusal) refusal = e;
    else if (/^22/.test(String((e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code ?? ""))) {
      // a Postgres data exception (number out of range, bad time …): the body's fault, and nothing was written
      refusal = new Refusal("bad_request", "a value does not fit the copy (number or time out of range)");
    } else {
      const err = e as { name?: string; code?: string; cause?: { code?: string } };
      log({ call, bridge: tok?.bridgeId ?? null, status: 503, error: err.name ?? "Error", code: err.cause?.code ?? err.code ?? null });
      refusal = new Refusal("unavailable", "the service could not store this call; retry with back-off");
    }
    return done(refusal.status, refusal.body(), refusal.code === "rate_limited" ? { "Retry-After": String(refusal.extra.retry_after_s) } : {}, refusal.reason);
  }

  function done(status: number, body: unknown, headers: Record<string, string> = {}, reason?: string) {
    log({ call, bridge: tok?.bridgeId ?? null, status, ...(reason ? { reason } : {}), ...(counts ? { counts } : {}), ms: Date.now() - started });
    return answer(body, status, headers);
  }
}
