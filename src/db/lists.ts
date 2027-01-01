/**
 * The long lists of the copy, a page at a time (rules in ./paging.ts): tickets, runs and events. Every query is scoped
 * with `ws.of(…)` first; search and cursor only add conditions. Plain relative imports only: the database tests run
 * this file with Node; src/live/data*.ts wrap each function in withWorkspace().
 */
import { and, count, eq, getTableColumns, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";

import { COUNT_CAP, decodeCursor, keysetPage, likeEscape, type KeyPart, type Page } from "./paging.ts";
import { events, records, runs, tickets } from "./schema.ts";
import { ticketConditions, type TicketFilter } from "./sets.ts";
import type { Workspace } from "./workspace.ts";

/** A time as the cursor carries it: ISO 8601 in UTC with microseconds (a JS Date would drop them and skip rows). */
export const usText = (expr: SQL) => sql<string>`to_char(${expr} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/* ---------- tickets ---------- */

/** Newest change first; (bridge, id) is the ticket's key, so no two tickets tie. */
export const TICKET_KEY: KeyPart[] = [
  { expr: sql`${tickets.updatedAt}`, type: "timestamptz" },
  { expr: sql`${tickets.bridgeId}`, type: "uuid" },
  { expr: sql`${tickets.id}`, type: "int" },
];
export const ticketKeyOf = (t: { sortAt: string; bridgeId: string; id: number }) => [t.sortAt, t.bridgeId, t.id];
/**
 * Drizzle writes a column inside a selected `sql` without its table when the query has one table, so a nested select would
 * compare its own column with itself (any Bridge). Name the outer table: `${tickets}."bridge_id"`, never `${tickets.bridgeId}`.
 */
/** A ticket's columns and its landing data (the Bridge's `result` record: `pr_state`, `conflict_paths`, `gate_state`), for its pull request's state. */
export const ticketWithPr = {
  ...getTableColumns(tickets),
  prResult: sql<Record<string, unknown> | null>`(select r.data from ${records} r where r.bridge_id = ${tickets}."bridge_id" and r.kind = 'result' and r.key = ${tickets}."id"::text)`,
};
const ticketCols = { ...ticketWithPr, sortAt: usText(sql`${tickets.updatedAt}`) };

/**
 * Search over tickets: the number (`126` or `#126`), the source key and the external ref (case-insensitive, anywhere in
 * them), or every word in the title. `%`, `_` and `\` are taken literally.
 */
export function ticketSearch(q: string | undefined): SQL | undefined {
  if (!q) return undefined;
  const pat = `%${likeEscape(q)}%`;
  const words = q.split(" ").filter(Boolean).slice(0, 8);
  const num = /^#?(\d{1,9})$/.exec(q);
  return or(
    num ? eq(tickets.id, Number(num[1])) : undefined,
    ilike(tickets.sourceKey, pat),
    ilike(tickets.externalRef, pat),
    and(...words.map((w) => ilike(tickets.title, `%${likeEscape(w)}%`))),
  );
}

export type TicketQuery = {
  state?: string; states?: string[]; /** leaves this state out */ notState?: string; project?: string; filter?: TicketFilter; q?: string;
};

export function ticketWhere(ws: Workspace, o: TicketQuery, ...more: (SQL | undefined)[]) {
  return ws.of(
    tickets,
    o.state ? eq(tickets.state, o.state) : undefined,
    o.states ? inArray(tickets.state, o.states) : undefined,
    o.notState ? ne(tickets.state, o.notState) : undefined,
    o.project ? eq(tickets.project, o.project) : undefined,
    ...ticketConditions(o.filter ?? {}),
    ticketSearch(o.q),
    ...more,
  );
}

async function cappedCount(ws: Workspace, where: SQL, table: typeof tickets | typeof runs | typeof events = tickets, cap = COUNT_CAP) {
  const sub = ws.db.select({ one: sql`1` }).from(table).where(where).limit(cap + 1).as("c");
  const [r] = await ws.db.select({ n: count() }).from(sub);
  return r.n;
}

export type TicketPage = Page<typeof tickets.$inferSelect & { sortAt: string; prResult: Record<string, unknown> | null }> & {
  /** tickets of this list that changed after paging started: they moved up to page 1 and are not on later pages */
  changedSince: number;
};

/** Tickets, newest change first, one page. `cursor` is what a previous page gave as next or prev. */
export async function ticketPage(ws: Workspace, o: TicketQuery & { cursor?: string; limit: number; now?: Date }): Promise<TicketPage> {
  const cursor = decodeCursor(o.cursor, "tickets", ["timestamptz", "uuid", "int"]);
  const page = await keysetPage({
    list: "tickets",
    parts: TICKET_KEY,
    cursor,
    limit: o.limit,
    now: o.now,
    keyOf: ticketKeyOf,
    fetch: (k, order, limit) => ws.db.select(ticketCols).from(tickets).where(ticketWhere(ws, o, k)).orderBy(order).limit(limit),
    countBefore: (k) => cappedCount(ws, ticketWhere(ws, o, k)),
  });
  const changedSince = cursor?.since ? await cappedCount(ws, ticketWhere(ws, o, sql`${tickets.updatedAt} > ${cursor.since}::timestamptz`), tickets, 999) : 0;
  return { ...page, changedSince };
}

/** Tickets per state with the same filters and search as the list (never narrowed by the page or the state tab). */
export async function ticketCounts(ws: Workspace, o: Omit<TicketQuery, "state">) {
  const rows = await ws.db.select({ state: tickets.state, n: count() }).from(tickets).where(ticketWhere(ws, o)).groupBy(tickets.state);
  return Object.fromEntries(rows.map((r) => [r.state, r.n])) as Record<string, number>;
}

/* ---------- runs ---------- */

/** Same columns everywhere a run row shows: the run and its ticket's title and state. */
export const runWithTicket = {
  jobKey: runs.jobKey,
  runId: runs.runId,
  ticketId: runs.ticketId,
  project: runs.project,
  runner: runs.runner,
  route: runs.route,
  host: runs.host,
  state: runs.state,
  phase: runs.phase,
  started: runs.started,
  durationS: runs.durationS,
  runUrl: runs.runUrl,
  title: tickets.title,
  ticketState: tickets.state,
  attempt: sql<string | null>`substring(${runs.jobKey} from ':(r[0-9]+)$')`,
  bridgeId: runs.bridgeId,
};

/** Newest first: start time, or when the copy first saw a run that has not started; (bridge, job key) breaks ties. */
export const RUN_SORT = sql`coalesce(${runs.started}, ${runs.seenAt})`;
export const RUN_KEY: KeyPart[] = [
  { expr: RUN_SORT, type: "timestamptz" },
  { expr: sql`${runs.bridgeId}`, type: "uuid" },
  { expr: sql`${runs.jobKey}`, type: "text" },
];

export type RunQuery = { project?: string; ticket?: number; bridge?: string; host?: string };
const runWhere = (ws: Workspace, o: RunQuery, ...more: (SQL | undefined)[]) =>
  ws.of(
    runs,
    o.project ? eq(runs.project, o.project) : undefined,
    o.ticket !== undefined ? eq(runs.ticketId, o.ticket) : undefined,
    o.bridge ? eq(runs.bridgeId, o.bridge) : undefined,
    o.host ? eq(runs.host, o.host) : undefined,
    ...more,
  );

/** Runs, newest first, one page. */
export async function runPage(ws: Workspace, o: RunQuery & { cursor?: string; limit: number }) {
  const cursor = decodeCursor(o.cursor, "runs", ["timestamptz", "uuid", "text"]);
  const cols = { ...runWithTicket, sortAt: usText(RUN_SORT) };
  const page = await keysetPage({
    list: "runs",
    parts: RUN_KEY,
    cursor,
    limit: o.limit,
    keyOf: (r: { sortAt: string; bridgeId: string; jobKey: string }) => [r.sortAt, r.bridgeId, r.jobKey],
    fetch: (k, order, limit) =>
      ws.db
        .select(cols)
        .from(runs)
        .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), ws.sameBridge(tickets, runs)))
        .where(runWhere(ws, o, k))
        .orderBy(order)
        .limit(limit),
    countBefore: (k) => cappedCount(ws, runWhere(ws, o, k), runs),
  });
  return page;
}

export async function runCount(ws: Workspace, o: RunQuery) {
  return cappedCount(ws, runWhere(ws, o), runs);
}

/* ---------- events ---------- */

export const eventCols = {
  bridgeId: events.bridgeId,
  source: events.source,
  id: events.id,
  ts: events.ts,
  kind: events.kind,
  ticketId: events.ticketId,
  jobKey: events.jobKey,
  createdBy: events.createdBy,
  body: events.body,
  data: events.data,
  sortAt: usText(sql`${events.ts}`),
};
export type EventRow = Omit<typeof events.$inferSelect, "orgId"> & { sortAt: string };

/** Newest first; (bridge, source, id) is the event's key. */
export const EVENT_KEY: KeyPart[] = [
  { expr: sql`${events.ts}`, type: "timestamptz" },
  { expr: sql`${events.bridgeId}`, type: "uuid" },
  { expr: sql`${events.source}`, type: "text" },
  { expr: sql`${events.id}`, type: "int" },
];
export const eventKeyOf = (e: { sortAt: string; bridgeId: string; source: string; id: number }) => [e.sortAt, e.bridgeId, e.source, e.id];

export type EventQuery = {
  /** a condition on events (kind group, kinds, ticket); the project needs the ticket join */
  where?: SQL;
  /** events carry no project: it is their ticket's */
  project?: string;
};

function eventFetch(ws: Workspace, o: EventQuery) {
  return (k: SQL | undefined, order: SQL, limit: number) => {
    const q = ws.db.select(eventCols).from(events);
    const where = ws.of(events, o.where, k);
    if (!o.project) return q.where(where).orderBy(order).limit(limit);
    return q
      .innerJoin(tickets, and(eq(tickets.id, events.ticketId), ws.sameBridge(tickets, events)))
      .where(and(where, eq(tickets.project, o.project)))
      .orderBy(order)
      .limit(limit);
  };
}

async function eventCountBefore(ws: Workspace, o: EventQuery, k: SQL | undefined, cap = COUNT_CAP) {
  const where = ws.of(events, o.where, k);
  const base = ws.db.select({ one: sql`1` }).from(events);
  const sub = (o.project ? base.innerJoin(tickets, and(eq(tickets.id, events.ticketId), ws.sameBridge(tickets, events))).where(and(where, eq(tickets.project, o.project))) : base.where(where)).limit(cap + 1).as("c");
  const [r] = await ws.db.select({ n: count() }).from(sub);
  return r.n;
}

export async function eventPage(ws: Workspace, o: EventQuery & { cursor?: string; limit: number }) {
  const cursor = decodeCursor(o.cursor, "events", ["timestamptz", "uuid", "text", "int"]);
  return keysetPage({
    list: "events",
    parts: EVENT_KEY,
    cursor,
    limit: o.limit,
    keyOf: eventKeyOf,
    fetch: eventFetch(ws, o),
    countBefore: (k) => eventCountBefore(ws, o, k),
  });
}

export const eventCount = (ws: Workspace, o: EventQuery) => eventCountBefore(ws, o, undefined);
