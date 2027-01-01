/** Reads for the watch screens (Live map, Pipeline, Timeline). Everything comes from the copy the Bridge pushes. */
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";

import { events, runs, tickets } from "@/db/schema";
import { withWorkspace } from "@/db/workspace";

import { ACTIVE_RUN, type Project } from "./data";
import { stageOf } from "./format";

const tp = (p: Project) => (p ? eq(tickets.project, p) : undefined);
const rp = (p: Project) => (p ? eq(runs.project, p) : undefined);

export const startOfDayUtc = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
const DAY = 86_400_000;

/* ---------- Live map ---------- */

/** Runs per host that started in the 24 h before `now`, and how many of them completed. */
export async function getHostRuns24h(now: Date, project?: Project) {
  const rows = await withWorkspace(({ db, of }) => db
    .select({ host: runs.host, n: count(), ok: sql<number>`count(*) filter (where ${runs.state} = 'completed')`.mapWith(Number) })
    .from(runs)
    .where(of(runs, gte(runs.started, new Date(now.getTime() - DAY)), isNotNull(runs.host), rp(project)))
    .groupBy(runs.host));
  return Object.fromEntries(rows.map((r) => [r.host!, { n: r.n, ok: r.ok }])) as Record<string, { n: number; ok: number }>;
}

/** What the forge side shows: open PRs (tickets in review with a PR) and PRs torca saw merged in the last 24 h. */
export async function getForge(now: Date, project?: Project) {
  const [open, [merged]] = await withWorkspace(({ db, of, sameBridge }) => Promise.all([
    db
      .select({ id: tickets.id, prUrl: tickets.prUrl })
      .from(tickets)
      .where(of(tickets, eq(tickets.state, "in_review"), isNotNull(tickets.prUrl), tp(project)))
      .orderBy(desc(tickets.updatedAt)),
    db
      .select({ n: count() })
      .from(events)
      .leftJoin(tickets, and(eq(tickets.id, events.ticketId), sameBridge(tickets, events)))
      .where(of(events, eq(events.kind, "reconcile.pr_merged"), gte(events.ts, new Date(now.getTime() - DAY)), tp(project))),
  ]));
  return { open, merged24h: merged?.n ?? 0 };
}

/* ---------- Pipeline ---------- */

/** Ticket states in the order a ticket moves, and the ones that wait aside. */
export const FLOW = ["ready", "claimed", "running", "in_review", "done"] as const;
/** Tickets read per state for the board (it shows 6 a column, 12 aside); claimed and running: all, up to PIPE_ALL. */
const PIPE_FEW = 12;
const PIPE_ALL = 500;
export const ASIDE = ["blocked", "held"] as const;

export type PipeTicket = Awaited<ReturnType<typeof getPipeline>>["tickets"][number];

/**
 * Tickets now in a pipeline column (done only if it changed today, UTC), when each entered its state (last `state`
 * event into it), and the median time tickets spent in each state over the last 7 days.
 * Column: a claimed ticket whose run has reached a host and started preparing counts as running.
 */
export async function getPipeline(now: Date, project?: Project) {
  const today = startOfDayUtc(now);
  return withWorkspace(async ({ db, of, sameBridge }) => {
  // Per state: how many there are, and only the newest few (the board shows 6 a column). Claimed and running are
  // bounded by the work slots and all read, since a claimed ticket whose run is working moves to the running column.
  const ranked = db
    .select({
      id: tickets.id, state: tickets.state, title: tickets.title, project: tickets.project, flags: tickets.flags, prUrl: tickets.prUrl, updatedAt: tickets.updatedAt,
      rn: sql<number>`row_number() over (partition by ${tickets.state} order by ${tickets.updatedAt} desc, ${tickets.bridgeId} desc, ${tickets.id} desc)`.as("rn"),
      inState: sql<number>`count(*) over (partition by ${tickets.state})`.as("in_state"),
    })
    .from(tickets)
    .where(
      of(
        tickets,
        or(inArray(tickets.state, ["ready", "claimed", "running", "in_review", ...ASIDE]), and(eq(tickets.state, "done"), gte(tickets.updatedAt, today))),
        tp(project),
      ),
    )
    .as("ranked");
  const picked = await db
    .select()
    .from(ranked)
    .where(sql`${ranked.rn} <= case when ${ranked.state} in ('claimed', 'running') then ${PIPE_ALL}::int else ${PIPE_FEW}::int end`)
    .orderBy(desc(ranked.updatedAt));
  const stateCounts: Record<string, number> = {};
  for (const r of picked) stateCounts[r.state] = Number(r.inState);
  const rows = picked.map(({ rn: _rn, inState: _n, ...t }) => (void _rn, void _n, t));

  const ids = rows.map((r) => r.id);
  const [entered, phases, moves, recent] = await Promise.all([
    ids.length
      ? db
          .select({ ticketId: events.ticketId, to: sql<string>`${events.data}->>'to'`, at: sql<Date>`max(${events.ts})`.mapWith((v) => new Date(v)) })
          .from(events)
          .where(of(events, inArray(events.kind, ["state", "claim"]), inArray(events.ticketId, ids)))
          .groupBy(events.ticketId, sql`${events.data}->>'to'`)
      : Promise.resolve([]),
    ids.length
      ? db
          .select({ ticketId: runs.ticketId, phase: runs.phase, host: runs.host, started: runs.started })
          .from(runs)
          .where(of(runs, inArray(runs.state, ACTIVE_RUN), inArray(runs.ticketId, ids)))
          .orderBy(asc(runs.started))
      : Promise.resolve([]),
    db
      .select({ ticketId: events.ticketId, ts: events.ts, to: sql<string>`${events.data}->>'to'`, run: sql<string | null>`${events.data}->>'run'` })
      .from(events)
      .leftJoin(tickets, and(eq(tickets.id, events.ticketId), sameBridge(tickets, events)))
      .where(of(events, inArray(events.kind, ["state", "claim"]), gte(events.ts, new Date(now.getTime() - 8 * DAY)), tp(project)))
      .orderBy(asc(events.ticketId), asc(events.ts)),
    db
      .select({ ticketId: runs.ticketId, attempt: sql<string | null>`substring(${runs.jobKey} from ':r([0-9]+)$')`, state: runs.state, started: runs.started, durationS: runs.durationS })
      .from(runs)
      .where(of(runs, gte(runs.started, new Date(now.getTime() - 7 * DAY)), rp(project))),
  ]);

  const enteredAt = new Map(entered.map((e) => [`${e.ticketId}:${e.to}`, e.at]));
  const phaseOf = new Map(phases.map((p) => [p.ticketId, p]));

  // Time in a state = from the event into it to the next state event of the same ticket; counted when it ended in the last 7 days.
  const spans: Record<string, number[]> = {};
  const since = now.getTime() - 7 * DAY;
  for (let i = 0; i + 1 < moves.length; i++) {
    const a = moves[i];
    const b = moves[i + 1];
    if (a.ticketId !== b.ticketId || b.ts.getTime() < since) continue;
    (spans[a.to] ??= []).push((b.ts.getTime() - a.ts.getTime()) / 1000);
  }
  // torca keeps a ticket "claimed" for the whole job and moves it to running only when the job is accepted, so the
  // state changes cannot time those two: claimed = claim to run start, running = run time of ended runs.
  const claimAt = new Map<string, number>();
  for (const m of moves) if (m.to === "claimed") claimAt.set(`${m.ticketId}:${m.run}`, m.ts.getTime());
  spans.claimed = [];
  spans.running = [];
  for (const r of recent) {
    const c = claimAt.get(`${r.ticketId}:${r.attempt}`);
    if (c !== undefined && r.started) spans.claimed.push(Math.max(0, (r.started.getTime() - c) / 1000));
    if (!ACTIVE_RUN.includes(r.state) && r.durationS !== null) spans.running.push(r.durationS);
  }
  for (const k of ["claimed", "running"]) if (!spans[k].length) delete spans[k];
  const medians = Object.fromEntries(
    Object.entries(spans).map(([s, xs]) => {
      xs.sort((x, y) => x - y);
      const m = xs.length % 2 ? xs[(xs.length - 1) / 2] : (xs[xs.length / 2 - 1] + xs[xs.length / 2]) / 2;
      return [s, { medianS: Math.round(m), n: xs.length }];
    }),
  ) as Record<string, { medianS: number; n: number }>;

  return {
    today,
    medians,
    stateCounts,
    tickets: rows.map((t) => {
      const run = phaseOf.get(t.id) ?? null;
      const working = !!run?.host && !!stageOf(run.phase) && stageOf(run.phase)!.stage !== "claimed";
      const column = t.state === "running" || (t.state === "claimed" && working) ? "running" : t.state;
      return { ...t, column, since: enteredAt.get(`${t.id}:${t.state}`) ?? null, run };
    }),
  };
  });
}

/* ---------- Timeline ---------- */

export const RANGES = { "6h": 6 * 3_600_000, "24h": DAY, "7d": 7 * DAY } as const;
export type Range = keyof typeof RANGES;

/** Runs with a start that overlap [from, now]: ended after `from`, or still going. */
export async function getTimeline(from: Date, now: Date, project?: Project) {
  return withWorkspace(({ db, of, sameBridge }) => db
    .select({
      jobKey: runs.jobKey,
      ticketId: runs.ticketId,
      project: runs.project,
      route: runs.route,
      runner: runs.runner,
      host: runs.host,
      state: runs.state,
      started: runs.started,
      durationS: runs.durationS,
      title: tickets.title,
      attempt: sql<string | null>`substring(${runs.jobKey} from ':(r[0-9]+)$')`,
    })
    .from(runs)
    .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), sameBridge(tickets, runs)))
    .where(
      of(
        runs,
        isNotNull(runs.started),
        lt(runs.started, now),
        or(inArray(runs.state, ACTIVE_RUN), gte(sql`${runs.started} + make_interval(secs => coalesce(${runs.durationS}, 0))`, from)),
        rp(project),
      ),
    )
    .orderBy(asc(runs.started)));
}

/** The oldest start the copy still has, so the page can say how far back it reaches. */
export async function getOldestRun() {
  const [row] = await withWorkspace(({ db, of }) => db.select({ at: sql<Date | null>`min(${runs.started})`.mapWith((v) => (v ? new Date(v) : null)) }).from(runs).where(of(runs)));
  return row?.at ?? null;
}
