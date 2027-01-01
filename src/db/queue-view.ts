/**
 * What the queue screens read about the tickets of queues: counts by state (the progress bar), the title of a queue's
 * first ticket (what it is about), the groups of a queue's tickets, and one page of its tickets. Every query starts
 * with `ws.of(…)`: only this workspace's rows, and the Bridge chosen in the top bar. Every query is bounded: counts are
 * one row per (queue, state), the first titles one row per queue, groups at most `GROUPS_MAX`, tickets one page.
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { and, asc, count, desc, eq, inArray, isNotNull, notInArray, sql, type SQL } from "drizzle-orm";

import { pageOf, pageWindow, type PageSize } from "./needs-window.ts";
import { planTickets, runs, tickets } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

/** The queues one read may name (the list reads every queue of the workspace, at most 1,000). */
const QUEUES_MAX = 1000;
/** Rows of the grouped counts: queues × states, far below this in practice. */
const COUNT_ROWS_MAX = 20_000;
/** Groups of one queue that get a header with their own count. */
export const GROUPS_MAX = 200;
const ACTIVE_RUNS = ["running", "claimed", "scheduled", "pending"];

export type QueueRef = { bridgeId: string; id: string };
const keyOf = (q: QueueRef) => `${q.bridgeId}/${q.id}`;
const ids = (qs: QueueRef[]) => [...new Set(qs.map((q) => q.id))].slice(0, QUEUES_MAX);

export type QueueStats = {
  /** ticket count per state */
  byState: Record<string, number>;
  /** the newest change of any of its tickets */
  lastChange: Date | null;
  /** the title of its oldest ticket: what the queue is about */
  about: string | null;
};

/**
 * Counts by state, the newest ticket change and the first ticket's title, for each of the given queues, by
 * `<Bridge id>/<queue id>`. A queue without tickets has an entry with no counts.
 */
export async function queueStats(ws: Workspace, queues: QueueRef[]): Promise<Map<string, QueueStats>> {
  const out = new Map<string, QueueStats>(queues.map((q) => [keyOf(q), { byState: {}, lastChange: null, about: null }]));
  const names = ids(queues);
  if (!names.length) return out;
  const where = ws.of(tickets, inArray(tickets.queue, names));
  const [counts, firsts] = await Promise.all([
    ws.db
      .select({ bridgeId: tickets.bridgeId, queue: tickets.queue, state: tickets.state, n: count(), last: sql<Date | null>`max(${tickets.updatedAt})` })
      .from(tickets)
      .where(where)
      .groupBy(tickets.bridgeId, tickets.queue, tickets.state)
      .limit(COUNT_ROWS_MAX),
    ws.db
      .selectDistinctOn([tickets.bridgeId, tickets.queue], { bridgeId: tickets.bridgeId, queue: tickets.queue, title: tickets.title })
      .from(tickets)
      .where(where)
      .orderBy(asc(tickets.bridgeId), asc(tickets.queue), asc(tickets.createdAt), asc(tickets.id))
      .limit(QUEUES_MAX * 2),
  ]);
  for (const r of counts) {
    const s = out.get(`${r.bridgeId}/${r.queue}`);
    if (!s) continue;
    s.byState[r.state] = (s.byState[r.state] ?? 0) + r.n;
    const t = r.last ? new Date(r.last) : null;
    if (t && (!s.lastChange || t > s.lastChange)) s.lastChange = t;
  }
  for (const r of firsts) {
    const s = out.get(`${r.bridgeId}/${r.queue}`);
    if (s) s.about = r.title;
  }
  return out;
}

export type GroupCount = { group: string | null; total: number; done: number };

/** The groups of a queue's tickets with how many of their tickets are done (cancelled ones are left out of both); the no-group set is `group: null`. */
export async function queueGroups(ws: Workspace, q: QueueRef): Promise<GroupCount[]> {
  const rows = await ws.db
    .select({ group: tickets.group, total: count(), done: sql<number>`count(*) filter (where ${tickets.state} in ('done', 'completed'))`.mapWith(Number) })
    .from(tickets)
    .where(ws.of(tickets, eq(tickets.bridgeId, q.bridgeId), eq(tickets.queue, q.id), notInArray(tickets.state, ["cancelled"])))
    .groupBy(tickets.group)
    .orderBy(sql`${tickets.group} asc nulls last`)
    .limit(GROUPS_MAX);
  return rows;
}

/** Sort rank of a state: what needs a person first, finished work last. */
const RANK = sql`case ${tickets.state} when 'blocked' then 0 when 'held' then 1 when 'running' then 2 when 'claimed' then 2 when 'in_review' then 3 when 'ready' then 4 when 'retry' then 4 when 'done' then 6 when 'completed' then 6 when 'cancelled' then 7 else 5 end`;

export type QueueTicket = {
  bridgeId: string; id: number; state: string; title: string; project: string; group: string | null; afterIds: number[]; prUrl: string | null; updatedAt: Date;
  /** the plan's place and reason for a ready ticket */
  position: number | null; reason: string | null;
  /** the machine a handed-out ticket runs on */
  machine: string | null;
};

/** The condition a state filter adds: the states it names, or (`other`) every state no filter names. */
export function stateWhere(states: string[] | null, known: string[]): SQL | undefined {
  if (states === null) return undefined;
  return states.length ? inArray(tickets.state, states) : notInArray(tickets.state, known);
}

/**
 * One page of a queue's tickets: by group (no group last), then what needs a person first, then newest change first.
 * `states`: only these states (`[]` = every state `known` does not name); null = every ticket, cancelled ones too.
 * A ticket is on exactly one page: (group, rank, change, id) is a total order.
 */
export async function queueTickets(ws: Workspace, q: QueueRef, o: { states: string[] | null; known: string[]; page?: unknown; size: PageSize }) {
  const where = ws.of(tickets, eq(tickets.bridgeId, q.bridgeId), eq(tickets.queue, q.id), stateWhere(o.states, o.known));
  const [c] = await ws.db.select({ n: count() }).from(tickets).where(where);
  const w = pageWindow(c.n, pageOf(o.page), o.size);
  const planned = ws.of(planTickets, ws.sameBridge(planTickets, tickets), eq(planTickets.ticketId, tickets.id));
  const rows = c.n
    ? await ws.db
        .select({
          bridgeId: tickets.bridgeId, id: tickets.id, state: tickets.state, title: tickets.title, project: tickets.project, group: tickets.group, afterIds: tickets.afterIds, prUrl: tickets.prUrl, updatedAt: tickets.updatedAt,
          position: planTickets.position, reason: planTickets.reason,
        })
        .from(tickets)
        .leftJoin(planTickets, planned)
        .where(where)
        .orderBy(sql`${tickets.group} asc nulls last`, RANK, desc(tickets.updatedAt), desc(tickets.id))
        .limit(w.limit)
        .offset(w.offset)
    : [];
  // the machine of the handed-out tickets of this page: one bounded read of their active runs
  const handed = rows.filter((r) => r.state === "claimed" || r.state === "running").map((r) => r.id);
  const hosts = new Map<number, string>();
  if (handed.length) {
    const rs = await ws.db
      .select({ ticketId: runs.ticketId, host: runs.host })
      .from(runs)
      .where(ws.of(runs, eq(runs.bridgeId, q.bridgeId), inArray(runs.ticketId, handed), inArray(runs.state, ACTIVE_RUNS), isNotNull(runs.host)))
      .orderBy(desc(runs.started))
      .limit(handed.length * 4);
    for (const r of rs) if (r.ticketId !== null && r.host && !hosts.has(r.ticketId)) hosts.set(r.ticketId, r.host);
  }
  const list: QueueTicket[] = rows.map((r) => ({ ...r, machine: hosts.get(r.id) ?? null }));
  return { ...w, total: c.n, rows: list };
}

/** The ids of the finished tickets among `idsAfter` (same queue's Bridge): so "after #118" is said only while #118 is not done. */
export async function doneAmong(ws: Workspace, bridgeId: string, idsAfter: number[]): Promise<Set<number>> {
  const list = [...new Set(idsAfter)].slice(0, 500);
  if (!list.length) return new Set();
  const rs = await ws.db
    .select({ id: tickets.id })
    .from(tickets)
    .where(ws.of(tickets, eq(tickets.bridgeId, bridgeId), inArray(tickets.id, list), inArray(tickets.state, ["done", "completed"])))
    .limit(500);
  return new Set(rs.map((r) => r.id));
}

/** The first few tickets that need a person (stopped first, then held), newest change first: for the banner. */
export async function needsYou(ws: Workspace, q: QueueRef, limit = 3): Promise<{ id: number; title: string; state: string; bridgeId: string }[]> {
  return ws.db
    .select({ id: tickets.id, title: tickets.title, state: tickets.state, bridgeId: tickets.bridgeId })
    .from(tickets)
    .where(ws.of(tickets, eq(tickets.bridgeId, q.bridgeId), eq(tickets.queue, q.id), inArray(tickets.state, ["blocked", "held"])))
    .orderBy(sql`(${tickets.state} = 'blocked') desc`, desc(tickets.updatedAt), desc(tickets.id))
    .limit(Math.min(Math.max(1, limit), 10));
}

/** Tickets of a queue that are not finished, for the side panel: running, in review and still to do, at most `limit`, in the page's order. */
export async function openTickets(ws: Workspace, q: QueueRef, limit = 12): Promise<(Pick<QueueTicket, "id" | "state" | "title" | "project" | "updatedAt"> & { bridgeId: string })[]> {
  return ws.db
    .select({ bridgeId: tickets.bridgeId, id: tickets.id, state: tickets.state, title: tickets.title, project: tickets.project, updatedAt: tickets.updatedAt })
    .from(tickets)
    .where(and(ws.of(tickets, eq(tickets.bridgeId, q.bridgeId), eq(tickets.queue, q.id)), notInArray(tickets.state, ["done", "completed", "cancelled"])))
    .orderBy(RANK, desc(tickets.updatedAt), desc(tickets.id))
    .limit(Math.min(Math.max(1, limit), 50));
}
