/**
 * The Held page and the Projects page (story QUEUES-UI-HELD). Every query starts with `ws.of(…)`: only this workspace's
 * rows. Held tickets can be thousands: read one page at a time by the database (limit and offset, src/db/needs-window.ts).
 * Projects are few by nature (ui-rules "Paging and search"): read whole, at most PROJECTS_MAX.
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { and, asc, count, desc, eq, inArray, sql } from "drizzle-orm";

import { ticketSearch } from "./lists.ts";
import { pageOf, pageWindow, type PageSize } from "./needs-window.ts";
import { cleanSearch } from "./paging.ts";
import { cleanAddress } from "./repo-address.ts";
import { events, planTickets, records, tickets, tqueues } from "./schema.ts";
import type { QueueRef } from "./queues.ts";
import type { Workspace } from "./workspace.ts";

export const HELD_SIZE: PageSize = 25;
export const PROJECTS_MAX = 500;

export type HeldQuery = { project?: string; queues?: QueueRef[]; group?: string; release?: string; q?: string; page?: unknown; size?: PageSize };
export type HeldTicket = typeof tickets.$inferSelect & {
  /**
   * The digest a person approves when this row is selected: the ticket's own, and only when the stored text has the
   * same one (the title and body that the panel shows belong to it). null: Approve is off for this row.
   */
  digest: string | null;
};

function heldWhere(ws: Workspace, o: HeldQuery) {
  const queues = o.queues && (o.queues.length ? sql`(${sql.join(o.queues.map((q) => sql`(${tickets.bridgeId} = ${q.bridgeId} and ${tickets.queue} = ${q.id})`), sql` or `)})` : sql`false`);
  return ws.of(
    tickets,
    eq(tickets.state, "held"),
    o.project ? eq(tickets.project, o.project) : undefined,
    queues,
    o.group ? eq(tickets.group, o.group) : undefined,
    o.release ? eq(tickets.release, o.release) : undefined,
    ticketSearch(cleanSearch(o.q)),
  );
}

/** One page of held tickets, newest change first, with the digest each row is approved with. */
export async function heldList(ws: Workspace, o: HeldQuery) {
  const where = heldWhere(ws, o);
  const [c] = await ws.db.select({ n: count() }).from(tickets).where(where);
  const w = pageWindow(c.n, pageOf(o.page), o.size ?? HELD_SIZE);
  if (!c.n) return { ...w, total: 0, rows: [] as HeldTicket[] };
  const page = await ws.db.select().from(tickets).where(where).orderBy(desc(tickets.updatedAt), desc(tickets.bridgeId), desc(tickets.id)).limit(w.limit).offset(w.offset);
  return { ...w, total: c.n, rows: await withDigests(ws, page) };
}

/** The approvable digest of each ticket: the ticket record's, when its text record carries the same one. */
async function withDigests(ws: Workspace, rows: (typeof tickets.$inferSelect)[]): Promise<HeldTicket[]> {
  if (!rows.length) return [];
  const keys = [...new Set(rows.map((r) => String(r.id)))];
  const recs = await ws.db
    .select({ bridgeId: records.bridgeId, kind: records.kind, key: records.key, digest: sql<string | null>`${records.data}->>'digest'` })
    .from(records)
    .where(ws.of(records, inArray(records.kind, ["ticket", "ticket_text"]), inArray(records.key, keys), inArray(records.bridgeId, [...new Set(rows.map((r) => r.bridgeId))])));
  const m = new Map(recs.map((r) => [`${r.bridgeId}/${r.kind}/${r.key}`, r.digest]));
  return rows.map((r) => {
    const t = m.get(`${r.bridgeId}/ticket/${r.id}`) ?? null;
    const x = m.get(`${r.bridgeId}/ticket_text/${r.id}`) ?? null;
    return { ...r, digest: t && /^[0-9a-f]{64}$/.test(t) && t === x ? t : null };
  });
}

/** The tickets named, as the copy has them now (state and approvable digest): for checking a selection. */
export async function ticketsNow(ws: Workspace, bridgeId: string, ids: number[]) {
  if (!ids.length) return [];
  const rows = await ws.db.select().from(tickets).where(ws.of(tickets, eq(tickets.bridgeId, bridgeId), inArray(tickets.id, ids)));
  return withDigests(ws, rows);
}

/** The groups and releases held tickets have (for the filters), at most 200 each. */
export async function heldSets(ws: Workspace, project?: string) {
  const base = ws.of(tickets, eq(tickets.state, "held"), project ? eq(tickets.project, project) : undefined);
  const [g, r] = await Promise.all([
    ws.db.selectDistinct({ v: tickets.group }).from(tickets).where(and(base, sql`${tickets.group} is not null`)).orderBy(asc(tickets.group)).limit(200),
    ws.db.selectDistinct({ v: tickets.release }).from(tickets).where(and(base, sql`${tickets.release} is not null`)).orderBy(asc(tickets.release)).limit(200),
  ]);
  return { groups: g.map((x) => x.v!), releases: r.map((x) => x.v!) };
}

/* ---------- projects ---------- */

export type ProjectRow = {
  bridgeId: string;
  name: string;
  /** the id of its queue and that queue's name (null: not sent, or a queue not in the copy) */
  queue: string | null;
  queueName: string | null;
  weight: number | null;
  maxRunning: number | null;
  running: number | null;
  ready: number | null;
  held: number | null;
  setBy: string | null;
  setAt: string | null;
  digest: string | null;
  /** the Bridge sent the section `state` (values in effect and counts); without it they are unknown, not zero */
  hasState: boolean;
  /** the repository's default base branch, as the Bridge sent it (not part of the API) */
  baseBranch: string | null;
  /** its clone address, without credentials, and the name of its publisher */
  address: string | null;
  publisher: string | null;
};

const num = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
const str = (v: unknown) => (typeof v === "string" ? v : null);

function projectOf(bridgeId: string, d: Record<string, unknown>, queueName: string | null): ProjectRow {
  return {
    bridgeId, name: String(d.name ?? ""), queue: str(d.queue), queueName,
    weight: num(d.weight), maxRunning: num(d.max_running), running: num(d.running), ready: num(d.ready), held: num(d.held),
    setBy: str(d.set_by), setAt: str(d.set_at), digest: str(d.digest), baseBranch: str(d.base_branch), address: cleanAddress(d.repo), publisher: str(d.publisher), hasState: "running" in d || "weight" in d || "digest" in d,
  };
}

const projectCols = (ws: Workspace) => ({
  bridgeId: records.bridgeId,
  data: records.data,
  queueName: sql<string | null>`(select q.name from ${tqueues} q where q.org_id = ${ws.id} and q.bridge_id = ${records}."bridge_id" and q.id = ${records}."data"->>'queue')`,
});

/** Every project the Bridges sent (record `project`), by name. */
export async function projectRows(ws: Workspace): Promise<ProjectRow[]> {
  const r = await ws.db.select(projectCols(ws)).from(records).where(ws.of(records, eq(records.kind, "project"))).orderBy(asc(records.key), asc(records.bridgeId)).limit(PROJECTS_MAX);
  return r.map((x) => projectOf(x.bridgeId, x.data, x.queueName));
}

/** One project by name (`name` or `name@<Bridge id>` is resolved by the caller into `bridgeId`). */
export async function findProject(ws: Workspace, name: string, bridgeId?: string): Promise<ProjectRow[]> {
  const r = await ws.db.select(projectCols(ws)).from(records).where(ws.of(records, eq(records.kind, "project"), eq(records.key, name), bridgeId ? eq(records.bridgeId, bridgeId) : undefined)).limit(5);
  return r.map((x) => projectOf(x.bridgeId, x.data, x.queueName));
}

/** The latest changes of a project: the Bridge's `cloud.project_set` events, and any event that names it, newest first. */
export async function projectHistory(ws: Workspace, p: { bridgeId: string; name: string }, page: unknown) {
  const where = ws.of(events, eq(events.bridgeId, p.bridgeId), sql`${events.data}->>'project' = ${p.name}`);
  const [c] = await ws.db.select({ n: count() }).from(events).where(where);
  const w = pageWindow(c.n, pageOf(page), 10);
  const rows = c.n
    ? await ws.db.select({ id: events.id, source: events.source, ts: events.ts, kind: events.kind, createdBy: events.createdBy, data: events.data }).from(events).where(where).orderBy(desc(events.ts), desc(events.id)).limit(w.limit).offset(w.offset)
    : [];
  return { ...w, total: c.n, rows };
}

/** A project's first tickets in its Bridge's line (planned and still ready), in order. */
export async function projectLine(ws: Workspace, p: { bridgeId: string; name: string }, n = 5) {
  return ws.db
    .select({ id: planTickets.ticketId, title: tickets.title, position: planTickets.position, startsAt: planTickets.startsAt })
    .from(planTickets)
    .innerJoin(tickets, ws.of(tickets, ws.sameBridge(tickets, planTickets), eq(tickets.id, planTickets.ticketId)))
    .where(ws.of(planTickets, eq(planTickets.bridgeId, p.bridgeId), sql`${planTickets.position} is not null`, eq(tickets.project, p.name), inArray(tickets.state, ["ready", "retry"])))
    .orderBy(asc(planTickets.position))
    .limit(n);
}
