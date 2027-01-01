/**
 * The requests side of a `sync`, with the role torca_ingest (reads `requests`, writes only state and result):
 *
 * 1. Results: each one counts only for a request of the Bridge that sends it (`bridge_id` and `org_id` from the
 *    token), that went out (`sent`, or `expired` after it went out) and has no result yet. A result for an unknown id,
 *    for another Bridge's request, or a second result for the same request changes nothing.
 * 2. End of life: a request not done by `expires_at` is `expired` and never sent again. So is one the Bridge no longer
 *    takes: its last `hello` left the name out, or began another epoch than the one that was signed.
 * 3. Out: open requests (`waiting` or `sent`) whose `not_before` has come, oldest first, at most PER_ANSWER (the
 *    protocol's 10), are marked `sent` and returned as the exact text that was signed. A request is sent again in
 *    every answer until its result arrives (an answer can get lost; the Bridge runs an id once and answers again).
 *    An undone request is never picked: `undone` is set only on a `waiting` row, in one statement, and this one
 *    picks rows in one statement too, so the two never both win.
 *
 * Everything runs in one transaction with the Bridge row locked, so two `sync` calls of one Bridge do not interleave.
 * Logs one line per request whose state changes: id, name, Bridge, state. No arguments, no results.
 * No Next.js imports.
 */
import { sql } from "drizzle-orm";

import { takenNames } from "../server/requests.ts";
import type { Db, Owner } from "./store.ts";

export const PER_ANSWER = 10;
const RESULT_STATES = new Set(["done", "refused", "failed", "unknown"]);
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export type ResultIn = { id?: unknown; state?: unknown; refusal?: unknown; result?: unknown; finished_at?: unknown };

export async function exchange(d: Db, o: Owner, results: ResultIn[], now: Date, log: (l: Record<string, unknown>) => void = () => {}) {
  return d.transaction(async (tx) => {
    await tx.execute(sql`select id from bridges where id = ${o.bridgeId} and org_id = ${o.orgId} for update`);
    let taken = 0;
    for (const r of results) {
      if (typeof r.id !== "string" || !ULID.test(r.id)) continue;
      // a state torca may add later is kept as what we know of it: it did not run as asked
      const state = typeof r.state === "string" && RESULT_STATES.has(r.state) ? r.state : "failed";
      const finished = typeof r.finished_at === "string" && !Number.isNaN(Date.parse(r.finished_at)) ? new Date(r.finished_at) : now;
      const stored = { result: r.result ?? {}, refusal: r.refusal ?? null, finished_at: typeof r.finished_at === "string" ? r.finished_at : null };
      const u = await tx.execute<{ id: string; name: string }>(sql`
        update requests set state = ${state}, result = ${JSON.stringify(stored)}::jsonb, finished_at = ${finished}
        where id = ${r.id} and bridge_id = ${o.bridgeId} and org_id = ${o.orgId} and state in ('sent', 'expired')
        returning id, name`);
      for (const row of u.rows) log({ request: row.id, name: row.name, bridge: o.bridgeId, state });
      taken += u.rows.length;
    }
    const st = (await tx.execute<{ epoch: string | null; requests: string[] | null; host_actions: boolean | null }>(sql`
      select epoch, requests, host_actions from ingest_state where bridge_id = ${o.bridgeId} and org_id = ${o.orgId}`)).rows[0];
    const names = JSON.stringify(takenNames(st && { requests: st.requests, hostActions: st.host_actions }));
    const expired = await tx.execute<{ id: string; name: string }>(sql`
      update requests set state = 'expired'
      where bridge_id = ${o.bridgeId} and org_id = ${o.orgId} and state in ('waiting', 'sent')
        and (expires_at <= ${now} or not (${names}::jsonb ? name) or (signed::jsonb->>'epoch') is distinct from ${st?.epoch ?? null})
      returning id, name`);
    for (const row of expired.rows) log({ request: row.id, name: row.name, bridge: o.bridgeId, state: "expired" });
    const out = await tx.execute<{ id: string; name: string; signed: string; first: boolean; created_at: Date }>(sql`
      with pick as (
        select id from requests
        where bridge_id = ${o.bridgeId} and org_id = ${o.orgId} and state in ('waiting', 'sent')
          and coalesce(not_before, created_at) <= ${now} and expires_at > ${now}
        order by created_at, id
        limit ${PER_ANSWER}
      )
      update requests r set state = 'sent', sent_at = coalesce(r.sent_at, ${now})
      from pick where r.id = pick.id and r.state in ('waiting', 'sent')
      returning r.id, r.name, r.signed, (r.sent_at = ${now}) as first, r.created_at`);
    const rows = [...out.rows].sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at) || (a.id < b.id ? -1 : 1));
    for (const row of rows) if (row.first) log({ request: row.id, name: row.name, bridge: o.bridgeId, state: "sent" });
    // still open (waiting for its Undo window, or for a result): the answer asks for a short interval
    const open = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from requests
      where bridge_id = ${o.bridgeId} and org_id = ${o.orgId} and state in ('waiting', 'sent') and expires_at > ${now}`);
    return { signed: rows.map((r) => r.signed), results: taken, open: open.rows[0].n };
  });
}

/** While a request waits the Bridge is asked back this soon (the protocol's `watched_s`, 1 or more). */
export const WAITING_INTERVAL_S = 3;

/**
 * The answer's JSON text with `requests` written as the stored texts, byte for byte as signed: the rest of the body is
 * serialised normally and the request texts are spliced in, never parsed and written again.
 */
export function withRequests(body: Record<string, unknown>, signed: string[]): string {
  const rest = JSON.stringify({ ...body, requests: [] });
  const marker = '"requests":[]';
  const at = rest.indexOf(marker);
  if (at < 0) throw new Error("answer without requests");
  return rest.slice(0, at) + `"requests":[${signed.join(",")}]` + rest.slice(at + marker.length);
}
