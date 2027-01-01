/**
 * What starts next and the ticket queues of one workspace: the Bridge's forecast (`plans`, `plan_tickets`), its queues
 * (`tqueues`) and the tickets they hold. Every query starts with `ws.of(…)`: only this workspace's rows. Lists that can
 * grow (the line, the ready tickets out of it, held tickets, a queue's history) are read one page at a time by the
 * database (limit and offset, src/db/needs-window.ts); queues are few by nature and read whole.
 *
 * A planned ticket counts only while its ticket is still ready in the copy: one that is gone or already running is left
 * out (the plan is sent again only when its picture changes, so it can lag the tickets).
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, ne, notExists, or, sql, type SQL } from "drizzle-orm";

import { pageOf, pageWindow, type PageSize, type PageWindow } from "./needs-window.ts";
import { bridges, events, ingestState, planTickets, plans, requests, runs, tickets, tqueues } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

/** Ticket states that may stand in line (torca's intake reads these). */
export const READY_STATES = ["ready", "retry"];
/** Ticket states that hold a slot. */
export const RUNNING_STATES = ["claimed", "running"];
/** Run states that hold (or are about to hold) a slot of a worker. */
const ACTIVE_RUNS = ["running", "claimed", "scheduled", "pending"];
const LINE_SIZE: PageSize = 10;
const HELD_SHOWN = 6;

/** A queue of one Bridge: a queue id means nothing without its Bridge. */
export type QueueRef = { bridgeId: string; id: string };
/** `queues`: only tickets of these; a name can stand for one queue on each Bridge. An empty list matches nothing. */
export type LineQuery = { project?: string; queues?: QueueRef[]; page?: unknown; waitPage?: unknown };
export type LineRow = {
  bridgeId: string; ticketId: number; title: string; project: string; queue: string | null; state: string;
  position: number | null; likelyHost: string | null; startsAt: Date | null; etaS: number | null; code: string | null; reason: string | null;
  /** handed out, its run has no machine yet: it starts next, before the planned tickets */
  waitsForMachine?: boolean;
};
export type HeldRow = { bridgeId: string; id: number; title: string; project: string; queue: string | null; updatedAt: Date };
export type PlanHead = { bridgeId: string; at: Date; old: boolean; cut: boolean; placed: number; lookahead: number; horizonS: number; seenAt: Date };

type Filter = { project?: string; queues?: QueueRef[] };
/** The filters a line or a held list shares: project and queues (each with its Bridge). */
function ticketFilter(o: Filter): SQL | undefined {
  const queues = o.queues && (o.queues.length ? or(...o.queues.map((q) => and(eq(tickets.bridgeId, q.bridgeId), eq(tickets.queue, q.id)))) : sql`false`);
  return and(o.project ? eq(tickets.project, o.project) : undefined, queues);
}

/**
 * A ticket handed out (`claimed` or `running`) whose active runs (running, claimed, scheduled, pending) are all without a
 * host, and that has at least one. An older finished run on a host does not count; a handed-out ticket with no run in the
 * copy yet is not "waiting for a machine" (nothing says so), it stays in running. Same Bridge, same workspace.
 */
export function waitsForMachine(ws: Workspace): SQL {
  const mine = (...more: (SQL | undefined)[]) => ws.of(runs, ws.sameBridge(runs, tickets), eq(runs.ticketId, tickets.id), inArray(runs.state, ACTIVE_RUNS), ...more);
  return and(
    inArray(tickets.state, RUNNING_STATES),
    exists(ws.db.select({ one: sql`1` }).from(runs).where(mine())),
    notExists(ws.db.select({ one: sql`1` }).from(runs).where(mine(isNotNull(runs.host)))),
  ) as SQL;
}

const lineCols = {
  bridgeId: planTickets.bridgeId, ticketId: planTickets.ticketId, title: tickets.title, project: tickets.project, queue: tickets.queue, state: tickets.state,
  position: planTickets.position, likelyHost: planTickets.likelyHost, startsAt: planTickets.startsAt, etaS: planTickets.etaS, code: planTickets.code, reason: planTickets.reason,
};

const joinTicket = (ws: Workspace) => ws.of(tickets, ws.sameBridge(tickets, planTickets), eq(tickets.id, planTickets.ticketId));

/**
 * The line: first the tickets that wait for a machine (oldest first), then the planned tickets that are still ready.
 * Each Bridge has its own line, so planned tickets are never mixed by position. One window over both parts.
 */
async function linePage(ws: Workspace, o: Filter, page: unknown, planned: boolean) {
  const where = ws.of(planTickets, isNotNull(planTickets.position), inArray(tickets.state, READY_STATES), ticketFilter(o));
  const whereWait = ws.of(tickets, waitsForMachine(ws), ticketFilter(o));
  const [[c], [wc]] = await Promise.all([
    planned ? ws.db.select({ n: count() }).from(planTickets).innerJoin(tickets, joinTicket(ws)).where(where) : Promise.resolve([{ n: 0 }]),
    ws.db.select({ n: count() }).from(tickets).where(whereWait),
  ]);
  const w = pageWindow(wc.n + c.n, pageOf(page), LINE_SIZE);
  const waits: LineRow[] =
    w.offset < wc.n
      ? (
          await ws.db
            .select({ bridgeId: tickets.bridgeId, ticketId: tickets.id, title: tickets.title, project: tickets.project, queue: tickets.queue, state: tickets.state })
            .from(tickets)
            .where(whereWait)
            .orderBy(asc(tickets.updatedAt), asc(tickets.bridgeId), asc(tickets.id))
            .limit(w.limit)
            .offset(w.offset)
        ).map((r) => ({ ...r, position: null, likelyHost: null, startsAt: null, etaS: null, code: null, reason: null, waitsForMachine: true }))
      : [];
  const room = w.limit - waits.length;
  const rows: LineRow[] =
    c.n && room > 0
      ? await ws.db.select(lineCols).from(planTickets).innerJoin(tickets, joinTicket(ws)).where(where).orderBy(asc(planTickets.bridgeId), asc(planTickets.position), asc(planTickets.ticketId)).limit(room).offset(Math.max(0, w.offset - wc.n))
      : [];
  return { ...w, total: wc.n + c.n, rows: [...waits, ...rows] };
}

/**
 * Every ready ticket that is in no line, with the plan's reason when it gives one: so "next to start" and this list
 * always add up to the ready tickets, also for a Bridge that sends no plan and a ticket newer than the plan. Per
 * Bridge, highest priority first, then oldest.
 */
async function waitingPage(ws: Workspace, o: Filter, page: unknown) {
  const planned = ws.of(planTickets, ws.sameBridge(planTickets, tickets), eq(planTickets.ticketId, tickets.id));
  const where = ws.of(tickets, inArray(tickets.state, READY_STATES), isNull(planTickets.position), ticketFilter(o));
  const [c] = await ws.db.select({ n: count() }).from(tickets).leftJoin(planTickets, planned).where(where);
  const w = pageWindow(c.n, pageOf(page), LINE_SIZE);
  const rows: LineRow[] = c.n
    ? await ws.db
        .select({ ...lineCols, bridgeId: tickets.bridgeId, ticketId: tickets.id })
        .from(tickets)
        .leftJoin(planTickets, planned)
        .where(where)
        .orderBy(asc(tickets.bridgeId), sql`${tickets.priority} desc nulls last`, asc(tickets.createdAt), asc(tickets.id))
        .limit(w.limit)
        .offset(w.offset)
    : [];
  return { ...w, total: c.n, rows };
}

/** The newest held tickets and how many there are. */
export async function heldPage(ws: Workspace, o: Filter & { page?: unknown; size?: PageSize }) {
  const where = ws.of(tickets, eq(tickets.state, "held"), ticketFilter(o));
  const [c] = await ws.db.select({ n: count() }).from(tickets).where(where);
  const w = pageWindow(c.n, pageOf(o.page), o.size ?? LINE_SIZE);
  const rows: HeldRow[] = c.n
    ? await ws.db
        .select({ bridgeId: tickets.bridgeId, id: tickets.id, title: tickets.title, project: tickets.project, queue: tickets.queue, updatedAt: tickets.updatedAt })
        .from(tickets)
        .where(where)
        .orderBy(desc(tickets.updatedAt), desc(tickets.bridgeId), desc(tickets.id))
        .limit(w.limit)
        .offset(w.offset)
    : [];
  return { ...w, total: c.n, rows };
}

/** What each Bridge of the workspace has sent: its name, its torca version and whether queues and a plan arrived. */
export async function queueSupport(ws: Workspace) {
  const r = await ws.db
    .select({
      bridgeId: ingestState.bridgeId,
      name: bridges.name,
      version: ingestState.torcaVersion,
      plan: sql<boolean>`exists (select 1 from ${plans} p where p.bridge_id = ${ingestState.bridgeId} and p.org_id = ${ws.id})`,
      queues: sql<boolean>`exists (select 1 from ${tqueues} q where q.bridge_id = ${ingestState.bridgeId} and q.org_id = ${ws.id})`,
    })
    .from(ingestState)
    .innerJoin(bridges, and(eq(bridges.id, ingestState.bridgeId), eq(bridges.orgId, ws.id)))
    .where(ws.of(ingestState))
    .orderBy(asc(bridges.name));
  return r;
}

export type LineView = {
  heads: PlanHead[];
  counts: { running: number; next: number; waiting: number; held: number };
  next: PageWindow & { total: number; rows: LineRow[] };
  waiting: PageWindow & { total: number; rows: LineRow[] };
  held: { total: number; rows: HeldRow[] };
  /** no Bridge sent a plan: `waiting` then holds the ready tickets as the tickets know them */
  fromTickets: boolean;
};

/** The screen "what is next": counts, the line, the ready tickets out of it, the newest held. */
export async function lineView(ws: Workspace, o: LineQuery): Promise<LineView> {
  const f = { project: o.project, queues: o.queues };
  const heads: PlanHead[] = await ws.db
    .select({ bridgeId: plans.bridgeId, at: plans.at, old: plans.old, cut: plans.cut, placed: plans.placed, lookahead: plans.lookahead, horizonS: plans.horizonS, seenAt: plans.seenAt })
    .from(plans)
    .where(ws.of(plans))
    .orderBy(asc(plans.bridgeId));
  const fromTickets = heads.length === 0;
  const [next, waiting, held, [run]] = await Promise.all([
    linePage(ws, f, o.page, !fromTickets),
    waitingPage(ws, f, o.waitPage),
    heldPage(ws, { ...f, size: LINE_SIZE }),
    // running: handed out and not waiting for a machine; the others are in `next`, so no ticket is counted twice
    ws.db.select({ n: count() }).from(tickets).where(ws.of(tickets, inArray(tickets.state, RUNNING_STATES), sql`not (${waitsForMachine(ws)})`, ticketFilter(f))),
  ]);
  return {
    heads,
    counts: { running: run.n, next: next.total, waiting: waiting.total, held: held.total },
    next,
    waiting,
    held: { total: held.total, rows: held.rows.slice(0, HELD_SHOWN) },
    fromTickets,
  };
}

/** For each worker, the first tickets the plan expects it to start (at most `per` each). */
export async function likelyNextByHost(ws: Workspace, per = 2) {
  const ranked = ws.db
    .select({
      bridgeId: planTickets.bridgeId, host: planTickets.likelyHost, ticketId: planTickets.ticketId, title: tickets.title, position: planTickets.position, startsAt: planTickets.startsAt,
      rn: sql<number>`row_number() over (partition by ${planTickets.bridgeId}, ${planTickets.likelyHost} order by ${planTickets.position})`.as("rn"),
    })
    .from(planTickets)
    .innerJoin(tickets, joinTicket(ws))
    .where(ws.of(planTickets, isNotNull(planTickets.position), isNotNull(planTickets.likelyHost), inArray(tickets.state, READY_STATES)))
    .as("ranked");
  const rows = await ws.db.select().from(ranked).where(sql`${ranked.rn} <= ${per}`).orderBy(ranked.host, ranked.position);
  return rows.map(({ rn: _rn, ...r }) => r); // eslint-disable-line @typescript-eslint/no-unused-vars
}

/** The newest finished runs a project's usual time is taken from, and the fewest that say anything. */
const USUAL_OF = 20;
const USUAL_MIN = 3;

/**
 * How long a ticket run of each project that runs something now usually takes: the median of its newest finished ones,
 * by "<Bridge id>/<project>". A project with fewer than three is left out.
 */
export async function usualTimes(ws: Workspace): Promise<Map<string, number>> {
  const current = ws.db
    .selectDistinct({ bridgeId: runs.bridgeId, project: runs.project })
    .from(runs)
    .where(ws.of(runs, inArray(runs.state, ACTIVE_RUNS), isNotNull(runs.host), isNotNull(runs.project)));
  const ranked = ws.db
    .select({
      bridgeId: runs.bridgeId, project: runs.project, durationS: runs.durationS,
      rn: sql<number>`row_number() over (partition by ${runs.bridgeId}, ${runs.project} order by ${runs.started} desc nulls last)`.as("rn"),
    })
    .from(runs)
    .where(ws.of(runs, inArray(runs.state, ["finished", "completed", "failed"]), isNotNull(runs.ticketId), sql`${runs.durationS} > 0`, sql`(${runs.bridgeId}, ${runs.project}) in ${current}`))
    .as("ranked");
  const rows = await ws.db
    .select({ bridgeId: ranked.bridgeId, project: ranked.project, usual: sql<number>`(percentile_cont(0.5) within group (order by ${ranked.durationS}))::int` })
    .from(ranked)
    .where(sql`${ranked.rn} <= ${USUAL_OF}`)
    .groupBy(ranked.bridgeId, ranked.project)
    .having(sql`count(*) >= ${USUAL_MIN}`);
  return new Map(rows.map((r) => [`${r.bridgeId}/${r.project}`, r.usual]));
}

/** What runs on each worker now, oldest start first: a tile keeps its place while others come and go after it. */
export async function runningByHost(ws: Workspace) {
  return ws.db
    .select({ bridgeId: runs.bridgeId, host: runs.host, jobKey: runs.jobKey, ticketId: runs.ticketId, title: tickets.title, project: sql<string | null>`coalesce(${runs.project}, ${tickets.project})`, state: runs.state, phase: runs.phase, started: runs.started })
    .from(runs)
    .leftJoin(tickets, ws.of(tickets, ws.sameBridge(tickets, runs), eq(tickets.id, runs.ticketId)))
    .where(ws.of(runs, inArray(runs.state, ACTIVE_RUNS), isNotNull(runs.host)))
    .orderBy(asc(runs.host), sql`${runs.started} asc nulls last`, asc(runs.jobKey))
    .limit(500);
}

export type QueueRow = typeof tqueues.$inferSelect;
const PRIORITY_ORDER = sql`case ${tqueues.priority} when 'high' then 0 when 'normal' then 1 when 'low' then 2 else 3 end`;

/** Every queue of the workspace: open ones by priority then name, then the closed ones, then the deleted ones that can still be restored. */
export async function queueRows(ws: Workspace): Promise<QueueRow[]> {
  return ws.db
    .select()
    .from(tqueues)
    .where(ws.of(tqueues))
    .orderBy(sql`${tqueues.deletedAt} is not null`, sql`${tqueues.closedAt} is not null`, PRIORITY_ORDER, asc(tqueues.name), asc(tqueues.bridgeId))
    .limit(1000);
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Each queue's address, by `<Bridge id>/<queue id>`: its name, with `@<Bridge id>` when another Bridge has a queue of that name (as for hosts). */
export function queuePages(rows: { bridgeId: string; id: string; name: string }[]): Map<string, string> {
  const on = new Map<string, Set<string>>();
  for (const q of rows) on.set(q.name, (on.get(q.name) ?? new Set()).add(q.bridgeId));
  return new Map(rows.map((q) => [`${q.bridgeId}/${q.id}`, on.get(q.name)!.size > 1 ? `${q.name}@${q.bridgeId}` : q.name]));
}

/**
 * One queue by its id, its present name, or an earlier name that still finds it, each with or without `@<Bridge id>`.
 * `page` is its address (`queuePages`); `moved` is true when the caller used anything else, so the page can send the
 * reader to it. A live queue wins over a deleted one.
 */
export async function findQueue(ws: Workspace, nameOrId: string, now: Date = new Date()): Promise<{ queue: QueueRow; page: string; moved: boolean } | null> {
  const at = nameOrId.lastIndexOf("@");
  const key = at > 0 ? nameOrId.slice(0, at) : nameOrId;
  const bridge = at > 0 ? nameOrId.slice(at + 1) : undefined;
  if (bridge !== undefined && !UUID.test(bridge)) return null;
  const rows = await ws.db
    .select()
    .from(tqueues)
    .where(ws.of(tqueues, bridge ? eq(tqueues.bridgeId, bridge) : undefined, or(eq(tqueues.id, key), eq(tqueues.name, key), sql`${tqueues.oldNames} ? ${key}`)))
    .orderBy(sql`${tqueues.deletedAt} is not null`, asc(tqueues.bridgeId))
    .limit(20);
  const queue =
    rows.find((q) => q.name === key) ??
    rows.find((q) => q.id === key) ??
    rows.find((q) => {
      const until = q.oldNames[key];
      return until && Date.parse(until) > now.getTime();
    });
  if (!queue) return null;
  const [twin] = await ws.db.select({ id: tqueues.id }).from(tqueues).where(ws.of(tqueues, eq(tqueues.name, queue.name), ne(tqueues.bridgeId, queue.bridgeId))).limit(1);
  const page = twin ? `${queue.name}@${queue.bridgeId}` : queue.name;
  return { queue, page, moved: page !== nameOrId };
}

/** A queue's line, one project at a time: how many of its ready tickets stand in line per project, and the first few. */
export async function queueLine(ws: Workspace, q: { bridgeId: string; id: string }, per = 5) {
  const where = ws.of(planTickets, eq(planTickets.bridgeId, q.bridgeId), isNotNull(planTickets.position), inArray(tickets.state, READY_STATES), eq(tickets.queue, q.id));
  const ranked = ws.db
    .select({
      ...lineCols,
      rn: sql<number>`row_number() over (partition by ${tickets.project} order by ${planTickets.position})`.as("rn"),
      n: sql<number>`count(*) over (partition by ${tickets.project})`.mapWith(Number).as("n"),
    })
    .from(planTickets)
    .innerJoin(tickets, joinTicket(ws))
    .where(where)
    .as("ranked");
  const rows = await ws.db.select().from(ranked).where(sql`${ranked.rn} <= ${per}`).orderBy(ranked.project, ranked.position).limit(500);
  const by = new Map<string, { project: string; total: number; rows: LineRow[] }>();
  for (const { rn: _rn, n, ...r } of rows) { // eslint-disable-line @typescript-eslint/no-unused-vars
    const g = by.get(r.project) ?? { project: r.project, total: Number(n), rows: [] };
    g.rows.push(r as LineRow);
    by.set(r.project, g);
  }
  return [...by.values()];
}

/**
 * The Bridge events that name the queue (`data.queue_id`), newest first, one page at a time. A change asked from this
 * app also has its request (same workspace and Bridge, `data.request_id`): its name, arguments and the Bridge's result,
 * which says from what to what (`old` and `new`, `old_name`, `old_projects`). Changes made at the Bridge's command line
 * write no event (torca docs/cloud-protocol.md "Queue requests"): the queue's own `changed_at` / `changed_by` is all.
 */
export async function queueHistory(ws: Workspace, q: { bridgeId: string; id: string }, page: unknown, size: PageSize = LINE_SIZE) {
  const where = ws.of(events, eq(events.bridgeId, q.bridgeId), sql`${events.data}->>'queue_id' = ${q.id}`);
  const [c] = await ws.db.select({ n: count() }).from(events).where(where);
  const w = pageWindow(c.n, pageOf(page), size);
  const asked = and(eq(requests.orgId, ws.id), eq(requests.bridgeId, events.bridgeId), eq(requests.id, sql`${events.data}->>'request_id'`));
  const rows = c.n
    ? await ws.db
        .select({ id: events.id, source: events.source, ts: events.ts, kind: events.kind, createdBy: events.createdBy, data: events.data, request: requests.name, args: requests.args, result: requests.result })
        .from(events)
        .leftJoin(requests, asked)
        .where(where)
        .orderBy(desc(events.ts), desc(events.id))
        .limit(w.limit)
        .offset(w.offset)
    : [];
  return { ...w, total: c.n, rows };
}

/** One ticket's place: its queue (when the Bridge sent it) and its entry in the plan. */
export async function ticketPlace(ws: Workspace, t: { bridgeId: string; id: number; queue: string | null; state: string }) {
  // a ticket that already runs (or is done, held …) has no place in line, whatever an older plan says
  const [p] = !READY_STATES.includes(t.state) ? [] : await ws.db.select().from(planTickets).where(ws.of(planTickets, eq(planTickets.bridgeId, t.bridgeId), eq(planTickets.ticketId, t.id)));
  const [q] = t.queue ? await ws.db.select({ id: tqueues.id, name: tqueues.name }).from(tqueues).where(ws.of(tqueues, eq(tqueues.bridgeId, t.bridgeId), eq(tqueues.id, t.queue))) : [];
  const [h] = await ws.db.select({ at: plans.at, old: plans.old }).from(plans).where(ws.of(plans, eq(plans.bridgeId, t.bridgeId)));
  return { plan: p ?? null, queue: q ?? null, planAt: h?.at ?? null, planOld: h?.old ?? false };
}

/* ---------- changes asked from this app ---------- */

export type PendingQueue = { bridgeId: string; requestId: string; name: string | null; priority: string; weight: number; maxRunning: number | null; projects: string[]; state: string };
/** How long a done `queue.add` whose queue the copy does not have yet still shows as waiting. */
const ADD_SHOWN_MS = 10 * 60_000;

/**
 * The queues asked for here that the Bridge has not made yet, or made but not sent: open `queue.add` requests, and done
 * ones whose queue is not in the copy yet (for ten minutes). Shown as waiting: they cannot be opened or changed. Few
 * by nature (a Bridge holds at most 100 open requests; src/server/requests.ts): not paged, at most 50.
 */
export async function pendingQueues(ws: Workspace, now: Date = new Date()): Promise<PendingQueue[]> {
  const since = new Date(now.getTime() - ADD_SHOWN_MS);
  const rows = await ws.db
    .select({ bridgeId: requests.bridgeId, requestId: requests.id, args: requests.args, state: requests.state })
    .from(requests)
    .where(
      and(
        eq(requests.orgId, ws.id),
        ws.bridge ? eq(requests.bridgeId, ws.bridge) : undefined,
        eq(requests.name, "queue.add"),
        or(
          inArray(requests.state, ["waiting", "sent"]),
          and(
            eq(requests.state, "done"),
            sql`${requests.finishedAt} > ${since}`,
            sql`not exists (select 1 from ${tqueues} q where q.org_id = ${ws.id} and q.bridge_id = ${requests.bridgeId} and q.id = ${requests.result}->'result'->>'queue')`,
          ),
        ),
      ),
    )
    .orderBy(asc(requests.createdAt), asc(requests.id))
    .limit(50);
  return rows.map((r) => {
    const a = r.args as { name?: unknown; priority?: unknown; weight?: unknown; max_running?: unknown; projects?: unknown };
    return {
      bridgeId: r.bridgeId, requestId: r.requestId, state: r.state,
      name: typeof a.name === "string" ? a.name : null,
      priority: typeof a.priority === "string" ? a.priority : "normal",
      weight: typeof a.weight === "number" ? a.weight : 1,
      maxRunning: typeof a.max_running === "number" ? a.max_running : null,
      projects: Array.isArray(a.projects) ? a.projects.filter((p): p is string => typeof p === "string") : [],
    };
  });
}

/**
 * A queue renamed from here to `name` whose new name the copy does not have yet (the last hour): its Bridge and id, so
 * the new address works at once after a rename. null when there is none.
 */
export async function renamedTo(ws: Workspace, name: string, now: Date = new Date()): Promise<QueueRef | null> {
  const at = name.lastIndexOf("@");
  const key = at > 0 ? name.slice(0, at) : name;
  const bridge = at > 0 ? name.slice(at + 1) : undefined;
  if (bridge !== undefined && !UUID.test(bridge)) return null;
  // only while the queue is live and still has the name it had before that rename: renamed again since, it is not it
  const [r] = await ws.db
    .select({ bridgeId: requests.bridgeId, id: tqueues.id })
    .from(requests)
    .innerJoin(tqueues, and(eq(tqueues.orgId, requests.orgId), eq(tqueues.bridgeId, requests.bridgeId), eq(tqueues.id, sql`${requests.args}->>'queue'`), isNull(tqueues.deletedAt), sql`${tqueues.name} = ${requests.result}->'result'->>'old_name'`))
    .where(and(eq(requests.orgId, ws.id), eq(requests.name, "queue.rename"), eq(requests.state, "done"), bridge ? eq(requests.bridgeId, bridge) : undefined, sql`${requests.args}->>'name' = ${key}`, sql`${requests.finishedAt} > ${new Date(now.getTime() - 3_600_000)}`))
    .orderBy(desc(requests.finishedAt))
    .limit(1);
  return r ?? null;
}

/**
 * The projects a queue form can tick, per Bridge: those its queues name and those its tickets carry. Projects are
 * few by nature (`[projects.<p>]` of torca.toml); at most 500 per Bridge.
 */
export async function queueProjects(ws: Workspace): Promise<{ bridgeId: string; project: string }[]> {
  const r = await ws.db.execute<{ bridge_id: string; project: string }>(sql`
    select bridge_id, project from (
      select bridge_id, project, row_number() over (partition by bridge_id order by project) rn from (
        select distinct t.bridge_id, t.project from ${tickets} t where t.org_id = ${ws.id} and t.project <> '' ${ws.andBridge(sql`t.bridge_id`)}
        union
        select q.bridge_id, unnest(q.projects) from ${tqueues} q where q.org_id = ${ws.id} and q.deleted_at is null ${ws.andBridge(sql`q.bridge_id`)}
      ) p
    ) x where rn <= 500 order by bridge_id, project`);
  return r.rows.map((x) => ({ bridgeId: x.bridge_id, project: x.project }));
}
