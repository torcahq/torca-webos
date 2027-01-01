/**
 * Server side of App API v1: maps rows of the copy to the v1 JSON shapes and sends them, parsed through the schema
 * first so a drift between data and contract fails loudly (500 schema_drift) instead of reaching a client.
 */
import { access } from "@/auth/access";
import type { NextRequest } from "next/server";
import { connection } from "next/server";
import type { z } from "zod";

import type { getHosts, getRoutes, getSync, RunRow, TicketRow } from "@/live/data";
import { ACTIVE_RUN } from "@/live/data";
import type { EventRow } from "@/live/data-api";
import { hostWhy, slotsMaxOf } from "@/live/host-load";
import { prState } from "@/live/pr-state";
import { ageS, hostWord, iso, sourceOf, stageOf, toolsOf, whyNoWork } from "@/live/format";

import { BadCursor, cleanSearch, PAGE_MAX } from "@/db/paging";

import { ErrorBody, type ErrorBodyT, type EventT, type HostT, type RouteT, type RunT, type SyncT, type TicketT } from "./v1";

export { setJson } from "./set-json";

const NO_STORE = { "Cache-Control": "no-store" };

export class ApiError extends Error {
  constructor(
    readonly status: 400 | 404 | 503,
    readonly code: ErrorBodyT["error"]["code"],
    message: string,
  ) {
    super(message);
  }
}

function errorResponse(status: number, code: ErrorBodyT["error"]["code"], message: string) {
  return Response.json(ErrorBody.parse({ error: { code, message } }), { status, headers: NO_STORE });
}

/**
 * Runs a GET handler at request time (never prerendered: it reads the copy) and sends its body after parsing it
 * through `schema`.
 */
export async function serve<S extends z.ZodType>(schema: S, build: () => Promise<z.input<S>>): Promise<Response> {
  await connection();
  const who = await access();
  if (!who.ok) return errorResponse(401, "unauthorized", "Sign in first.");
  let body: unknown;
  try {
    body = await build();
  } catch (e) {
    if (e instanceof ApiError) return errorResponse(e.status, e.code, e.message);
    if (e instanceof BadCursor) return errorResponse(400, "bad_request", `cursor: ${e.message}; start again without it`);
    console.error("app api v1: read failed", e);
    return errorResponse(503, "unavailable", "The copy could not be read.");
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    console.error("app api v1: response does not fit its schema", parsed.error.issues.slice(0, 5));
    return errorResponse(500, "schema_drift", "The data no longer fits the v1 contract.");
  }
  return Response.json(parsed.data, { headers: NO_STORE });
}

/* ---------- query parameters ---------- */

/** A query parameter, trimmed; undefined when missing or empty. */
export function param(req: NextRequest, name: string) {
  const v = req.nextUrl.searchParams.get(name)?.trim();
  return v ? v : undefined;
}

export function intParam(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!/^\d{1,9}$/.test(value)) throw new ApiError(400, "bad_request", `${name} must be a whole number`);
  return Number(value);
}

export function wordParam(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!/^[a-z][a-z0-9_.]*$/.test(value)) throw new ApiError(400, "bad_request", `${name} must be a lowercase word like "in_review"`);
  return value;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function uuidParam(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  if (!UUID.test(value)) throw new ApiError(400, "bad_request", `${name} must be a Bridge id`);
  return value.toLowerCase();
}

export function timeParam(value: string | undefined, name: string) {
  if (value === undefined) return undefined;
  const d = new Date(value);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || Number.isNaN(d.getTime())) throw new ApiError(400, "bad_request", `${name} must be an ISO 8601 date-time`);
  return d;
}

/** `limit`: 1 … 100 (PAGE_MAX), 100 when not given; anything else is a 400. */
export function limitParam(req: NextRequest) {
  const v = intParam(param(req, "limit"), "limit");
  if (v !== undefined && (v < 1 || v > PAGE_MAX)) throw new ApiError(400, "bad_request", `limit must be 1 to ${PAGE_MAX}`);
  return v ?? PAGE_MAX;
}

/** `cursor`: the opaque `next_cursor` or `prev_cursor` of an earlier page; checked by the list it is used on. */
export const cursorParam = (req: NextRequest) => param(req, "cursor");

/** `q`: the search as typed; at most 200 characters. */
export function searchParam(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("q") ?? "";
  if (raw.length > 200) throw new ApiError(400, "bad_request", "q takes at most 200 characters");
  return cleanSearch(raw);
}

/** The paging fields every paged list answers with (see v1 Paging). */
export function pagingJson(p: { rows: unknown[]; start: number | null; next: string | null; prev: string | null }, matching: { n: number; exact: boolean } | null) {
  return {
    next_cursor: p.next,
    prev_cursor: p.prev,
    start: p.rows.length ? p.start : null,
    matching: matching ? { count: matching.n, exact: matching.exact } : null,
  };
}

/* ---------- rows → v1 JSON ---------- */

const isoOrNull = (d: Date | null | undefined) => iso(d) ?? null;

export const asOf = (sync: Awaited<ReturnType<typeof getSync>>) => (sync && sync.syncedAt.getTime() > 0 ? sync.syncedAt.toISOString() : null);

export function syncJson(sync: Awaited<ReturnType<typeof getSync>>, now: Date): SyncT {
  const at = asOf(sync);
  const age = sync && at ? ageS(sync.syncedAt, now) : null;
  return {
    state: !sync || age === null ? "waiting" : sync.lastError || age > sync.push.staleS ? "offline" : "live",
    bridge: sync?.bridge ?? null,
    synced_at: at,
    age_s: age,
    took_ms: sync ? sync.tookMs : null,
    last_error: sync?.lastError ? sync.lastError.split("\n")[0].slice(0, 500) : null,
    error_at: isoOrNull(sync?.errorAt),
    truncated: sync?.truncated ?? false,
    budgets_at: isoOrNull(sync?.budgetsAt),
  };
}

export function ticketJson(t: Omit<TicketRow, "sortAt" | "prResult"> & { prResult?: TicketRow["prResult"] }): TicketT {
  return {
    id: t.id,
    state: t.state,
    title: t.title,
    project: t.project,
    priority: t.priority,
    tier: t.tier,
    size: t.size,
    runs: t.runs,
    attempts: t.attempts,
    external_ref: t.externalRef,
    after_ids: t.afterIds,
    branch: t.branch,
    pr_url: t.prUrl,
    pr_state: prState(t, t.prResult),
    cost_usd: t.costUsd,
    flags: t.flags,
    source: sourceOf(t),
    group: t.group,
    release: t.release,
    created_at: t.createdAt.toISOString(),
    updated_at: t.updatedAt.toISOString(),
  };
}

export function runJson(r: RunRow): RunT {
  const active = ACTIVE_RUN.includes(r.state);
  return {
    job_key: r.jobKey,
    run_id: r.runId,
    ticket_id: r.ticketId,
    title: r.title,
    ticket_state: r.ticketState,
    project: r.project,
    attempt: r.attempt,
    runner: r.runner,
    route: r.route,
    host: r.host,
    state: r.state,
    active,
    phase: r.phase,
    stage: active ? (stageOf(r.phase)?.stage ?? null) : null,
    started_at: isoOrNull(r.started),
    duration_s: r.durationS,
    run_url: r.runUrl,
  };
}

type HostRow = Awaited<ReturnType<typeof getHosts>>[number];

/** The shared rule from src/live/format.ts, so pages and the API always agree. */
export function hostStatus(h: HostRow): HostT["status"] {
  return hostWord(h);
}

function reasonOf(h: HostRow): HostT["reason"] {
  const why = whyNoWork(h);
  return why ? { text: why.text, detail: why.detail ?? null } : null;
}

export function hostJson(h: HostRow): HostT {
  return {
    name: h.name,
    status: hostStatus(h),
    bridge_id: h.bridgeId,
    reason: reasonOf(h),
    accepting: h.accepting,
    draining: h.draining,
    stale: h.stale,
    slots_used: h.slotsUsed,
    slots_limit: h.slotsLimit,
    ...h.load,
    slots_max: slotsMaxOf(h.load, h.settings),
    why: hostWhy(h),
    settings: h.settings,
    scratch_free_gb: h.scratchFreeGb,
    report_age_s: h.reportAgeS,
    report_at: h.facts.report_at,
    version: h.facts.version,
    disk_total_gb: h.facts.disk_total_gb,
    runners: h.runners.map((r) => {
      const more = h.facts.runners.find((x) => x.name === r.name);
      return { name: r.name, available: r.available, authenticated: r.authenticated, auth_failed_at: r.auth_failed_at, version: more?.version ?? null, type: more?.type ?? null };
    }),
    tools: toolsOf(h) ?? null,
    seen_at: h.seenAt.toISOString(),
  };
}

export function routeJson(r: Awaited<ReturnType<typeof getRoutes>>[number]): RouteT {
  return { route: r.route, unstarted: r.unstarted, seen_at: r.seenAt.toISOString() };
}

export function eventJson(e: Omit<EventRow, "sortAt">): EventT {
  return {
    source: e.source as EventT["source"],
    id: e.id,
    ts: e.ts.toISOString(),
    kind: e.kind,
    ticket_id: e.ticketId,
    job_key: e.jobKey,
    created_by: e.createdBy,
    body: e.body,
    data: e.data,
  };
}

/* ---------- writes: signed requests ---------- */

/**
 * Runs a POST that asks for a signed request: the same sign-in check as serve(), then a same-origin
 * check (the `Origin` header must be this host) and a JSON body of at most 16 kB. `build` gets the body; a
 * RequestRefused becomes 403/409/422 with `{ error: { code, why, message } }`. Nothing about the key ever leaves here.
 */
export async function serveAct(req: Request, build: (body: Record<string, unknown>) => Promise<unknown>, opts: { maxBytes?: number } = {}): Promise<Response> {
  await connection();
  const who = await access();
  if (!who.ok) return errorResponse(401, "unauthorized", "Sign in first.");
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  const originHost = (() => {
    try {
      return origin ? new URL(origin).host : null;
    } catch {
      return null; // "null" or not a URL
    }
  })();
  if (!originHost || !host || originHost !== host) return errorResponse(403, "forbidden", "Requests are taken from this app's own pages only.");
  if (!(req.headers.get("content-type") ?? "").startsWith("application/json")) return errorResponse(400, "bad_request", "Send JSON.");
  const text = await req.text();
  if (text.length > (opts.maxBytes ?? 16_384)) return errorResponse(400, "bad_request", "The request is too large.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return errorResponse(400, "bad_request", "Send JSON.");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return errorResponse(400, "bad_request", "Send a JSON object.");
  try {
    return Response.json(await build(body as Record<string, unknown>), { headers: NO_STORE });
  } catch (e) {
    const { RequestRefused } = await import("@/server/requests");
    if (e instanceof RequestRefused) {
      const status = ["signed-out"].includes(e.why) ? 401 : ["not-allowed", "no-workspace", "not-admin", "off", "no-bridge", "not-taken", "not-shown", "unknown-name"].includes(e.why) ? 403 : ["changed", "not-yet", "too-many", "nothing-to-undo", "too-late"].includes(e.why) ? 409 : 422;
      return Response.json({ error: { code: "refused", why: e.why, message: e.message } }, { status, headers: NO_STORE });
    }
    // never the error itself in the answer: it could name a configuration value
    console.error("app api v1: request failed", (e as Error).name);
    return errorResponse(503, "unavailable", "The request could not be stored. Try again.");
  }
}
