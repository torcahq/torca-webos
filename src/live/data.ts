/** Reads for the live screens. Everything comes from the copy the Bridge pushes (src/ingest). */
import { and, asc, count, desc, eq, gte, inArray, sql } from "drizzle-orm";

import { ingestState, logLines, routes, runLogs, runs, syncState, tickets } from "@/db/schema";
import { cache } from "react";

import { bridgeCopies, copyState, type BridgeChoice } from "@/db/bridge-choices";
import { readHosts } from "@/db/hosts";
import { NEEDS_ORDER, NEEDS_YOU, needsPage } from "@/db/needs";
import { eventPage, runPage, runWithTicket as runCols, ticketCounts, ticketPage, ticketWithPr, type EventQuery, type RunQuery, type TicketQuery } from "@/db/lists";
import { filterValues, setRows, sharedSetKeys, type SetKind, type SetQuery, type TicketFilter } from "@/db/sets";
import { withWorkspace } from "@/db/workspace";
import { pushRules, readSettings } from "@/server/settings";

import { ACTIVE_RUN } from "./run-states";

export { ACTIVE_RUN };
export { NEEDS_YOU };

const startOfDayUtc = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
};

/** `undefined` = all projects. Tickets and runs both carry the project torca gave them. */
export type Project = string | undefined;
const tp = (p: Project) => (p ? eq(tickets.project, p) : undefined);
const rp = (p: Project) => (p ? eq(runs.project, p) : undefined);

/**
 * Every project in the copy with what is going on in it: projects with work in flight or waiting for a person first,
 * then by last change. Feeds the project switcher (built for hundreds of projects).
 */
export async function getProjects() {
  const needs = sql<number>`count(*) filter (where ${inArray(tickets.state, NEEDS_YOU)})`.mapWith(Number);
  const working = sql<number>`count(*) filter (where ${inArray(tickets.state, ["ready", "claimed", "running", "retry"])})`.mapWith(Number);
  const rows = await withWorkspace(({ db, of }) => db
    .select({
      project: tickets.project,
      n: count(),
      needsYou: needs,
      working,
      inReview: sql<number>`count(*) filter (where ${eq(tickets.state, "in_review")})`.mapWith(Number),
      updatedAt: sql<Date | null>`max(${tickets.updatedAt})`.mapWith((v) => (v ? new Date(v) : null)),
    })
    .from(tickets)
    .where(of(tickets))
    .groupBy(tickets.project));
  const busy = (r: (typeof rows)[number]) => r.needsYou + r.working + r.inReview;
  return rows.sort(
    (a, b) =>
      Number(busy(b) > 0) - Number(busy(a) > 0) ||
      b.needsYou - a.needsYou ||
      (b.updatedAt?.getTime() ?? 0) - (a.updatedAt?.getTime() ?? 0) ||
      a.project.localeCompare(b.project),
  );
}

/** The workspace's push interval and what follows from it (Settings → Workspace); once per request. */
export const getPush = cache(async () => pushRules(await withWorkspace(({ db, id }) => readSettings(db, id))));

export async function getSync() {
  // the Bridge that reported last (one per workspace today), with the push rules its staleness is judged by
  const [[row], push] = await Promise.all([
    withWorkspace(({ db, of }) => db.select().from(syncState).where(of(syncState)).orderBy(desc(syncState.syncedAt)).limit(1)),
    getPush(),
  ]);
  return row ? { ...row, push } : null;
}

/** Every Bridge of the workspace for the top bar's Bridge menu, whichever one is chosen; judged like the top bar's own state. */
export async function getBridgeChoices(now: Date): Promise<BridgeChoice[]> {
  const [rows, push] = await Promise.all([withWorkspace(({ db, id }) => bridgeCopies(db, id)), getPush()]);
  return rows.map((r) => ({ id: r.id, name: r.name, ...copyState(r, push.staleS, now) }));
}

const { bridgeId: _bridge, ...runWithTicket } = runCols;
void _bridge;

export type RunRow = Awaited<ReturnType<typeof getRuns>>[number];

export async function getRuns(limit = 100, project?: Project) {
  return withWorkspace(({ db, of, sameBridge }) =>
    db
      .select(runWithTicket)
      .from(runs)
      .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), sameBridge(tickets, runs)))
      .where(of(runs, rp(project)))
      .orderBy(desc(sql`coalesce(${runs.started}, ${runs.seenAt})`))
      .limit(limit),
  );
}

export async function getActiveRuns(project?: Project) {
  return withWorkspace(({ db, of, sameBridge }) =>
    db
      .select(runWithTicket)
      .from(runs)
      .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), sameBridge(tickets, runs)))
      .where(of(runs, inArray(runs.state, ACTIVE_RUN), rp(project)))
      .orderBy(asc(runs.started)),
  );
}

export async function getHosts() {
  return withWorkspace((ws) => readHosts(ws, new Date()));
}

export async function getRoutes() {
  return withWorkspace(({ db, of }) => db.select().from(routes).where(of(routes)).orderBy(asc(routes.route)));
}

export type { SetKind, SetRow, TicketFilter } from "@/db/sets";
export { SET_LIMIT } from "@/db/sets";

/** One page of tickets, newest change first (src/db/lists.ts). A bad cursor throws BadCursor. */
export const getTicketPage = (o: TicketQuery & { cursor?: string; limit: number }) => withWorkspace((ws) => ticketPage(ws, o));
export type TicketRow = Awaited<ReturnType<typeof getTicketPage>>["rows"][number];

/** Tickets per state with the filters and search of the list; never narrowed by the page. */
export async function getTicketCounts(project?: Project, f: TicketFilter = {}, q?: string) {
  return withWorkspace((ws) => ticketCounts(ws, { project, filter: f, q }));
}

/** One page of runs, newest first. */
export const getRunPage = (o: RunQuery & { cursor?: string; limit: number }) => withWorkspace((ws) => runPage(ws, o));
/** One page of events, newest first. */
export const getEventPage = (o: EventQuery & { cursor?: string; limit: number }) => withWorkspace((ws) => eventPage(ws, o));

/** The values that exist for each filter in the chosen project (a filter with none is not shown). */
export const getFilterValues = (project?: Project) => withWorkspace((ws) => filterValues(ws, project));

/** Groups and releases with their counts, computed in SQL over every ticket of the set (rules in src/db/sets.ts). */
export const getSets = (o: SetQuery) => withWorkspace((ws) => setRows(ws, o));

/** Keys among `keys` that more than one Bridge of the workspace uses: their links must name the Bridge. */
export const getSharedSetKeys = (kind: SetKind, keys: string[]) => withWorkspace((ws) => sharedSetKeys(ws, kind, keys));

/** Blocked tickets first, then held, newest change first in each, at most `limit` (the API's overview; the screen pages). */
export async function getNeedsYou(project?: Project, limit = 20) {
  return withWorkspace(({ db, of }) => db.select().from(tickets).where(of(tickets, inArray(tickets.state, NEEDS_YOU), tp(project))).orderBy(...NEEDS_ORDER).limit(Math.min(Math.max(1, limit), 50)));
}

/** One page of "Needs you" for the Overview: page and size are checked, the slice is cut in the database (src/db/needs.ts). */
export const getNeedsPage = (o: { project?: Project; page?: unknown; size?: unknown }) => withWorkspace((ws) => needsPage(ws, o));

/** Runs that started today (UTC), by outcome, and the cost of tickets that reached done or review today. */
export async function getToday(project?: Project) {
  const since = startOfDayUtc();
  const [byState, [cost]] = await withWorkspace(({ db, of }) =>
    Promise.all([
      db.select({ state: runs.state, n: count() }).from(runs).where(of(runs, gte(runs.started, since), rp(project))).groupBy(runs.state),
      db
        .select({ usd: sql<number | null>`sum(${tickets.costUsd})`, n: count() })
        .from(tickets)
        .where(of(tickets, gte(tickets.updatedAt, since), inArray(tickets.state, ["done", "in_review"]), tp(project))),
    ]),
  );
  const runsToday = byState.reduce((n, r) => n + r.n, 0);
  const ok = byState.find((r) => r.state === "completed")?.n ?? 0;
  return { since, runsToday, ok, failed: runsToday - ok - byState.filter((r) => ACTIVE_RUN.includes(r.state)).reduce((n, r) => n + r.n, 0), costUsd: cost?.usd ?? null, costTickets: cost?.n ?? 0 };
}

export async function getRun(jobKey: string) {
  return withWorkspace(async ({ db, of, sameBridge }) => {
    const [found] = await db
      .select({ ...runWithTicket, bridgeId: runs.bridgeId })
      .from(runs)
      .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), sameBridge(tickets, runs)))
      .where(of(runs, eq(runs.jobKey, jobKey)))
      .limit(1);
    if (!found) return null;
    const { bridgeId, ...run } = found;
    const [lines, [logInfo], [ticket], siblings, [st]] = await Promise.all([
      db.select().from(logLines).where(of(logLines, eq(logLines.bridgeId, bridgeId), eq(logLines.jobKey, jobKey))).orderBy(asc(logLines.n)),
      db.select().from(runLogs).where(of(runLogs, eq(runLogs.bridgeId, bridgeId), eq(runLogs.jobKey, jobKey))),
      run.ticketId === null ? Promise.resolve([]) : db.select(ticketWithPr).from(tickets).where(of(tickets, eq(tickets.bridgeId, bridgeId), eq(tickets.id, run.ticketId))),
      run.ticketId === null
        ? Promise.resolve([])
        : db
            .select({ jobKey: runs.jobKey, state: runs.state, started: runs.started })
            .from(runs)
            .where(of(runs, eq(runs.bridgeId, bridgeId), eq(runs.ticketId, run.ticketId)))
            .orderBy(asc(runs.started)),
      db.select({ share: ingestState.share }).from(ingestState).where(of(ingestState, eq(ingestState.bridgeId, bridgeId))),
    ]);
    // a Bridge that stopped sharing logs: no lines, as readRunLog
    const shared = !Array.isArray(st?.share) || st.share.includes("logs");
    return { run, lines: shared ? lines : [], logInfo: logInfo ?? null, ticket: ticket ?? null, siblings };
  });
}
