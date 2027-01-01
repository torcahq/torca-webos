/**
 * What `hello`, `sync` and `bye` do to the database, with the role torca_ingest. `org_id` and `bridge_id` always come
 * from the verified token, never from the body. .spec/DESIGN-one-path.md §4:
 *
 * - One transaction per call, with the Bridge row locked (`for update`), so two calls of one Bridge never interleave.
 * - A record is written only when its `rev` differs from the stored one (table `records`); kinds with a table of
 *   their own are then written there too. Events are unique per (Bridge, table, id) within the current epoch.
 * - A new `epoch` deletes the Bridge's copy (COPIED_TABLES) and starts again from event position 0.
 * - Any error rolls the whole call back: nothing is half-written.
 *
 * No Next.js imports.
 */
import { and, eq, getTableColumns, inArray, sql, type SQL } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgTable } from "drizzle-orm/pg-core";

import * as schema from "../db/schema.ts";
import type { BudgetJson, GuardJson, PauseJson, RunnerJson } from "../db/schema.ts";
import { KINDS, Refusal } from "./protocol.ts";

const { bridges, events, hosts, ingestState, planTickets, plans, records, routes, runs, samples, syncState, tickets, tqueues } = schema;

export type Db = NodePgDatabase<typeof schema>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type Owner = { orgId: string; bridgeId: string };
export type Position = { events: number; ticket_events: number };

/** A host report older than this, at the record's `as_of`, counts as stale (as `torca status` does for 2 minutes). */
const HOST_STALE_S = 120;

/* ---------- shared steps ---------- */

/** Locks the Bridge row for the rest of the transaction. The token names it, so it exists unless just deleted. */
async function lockBridge(tx: Tx, o: Owner) {
  const [b] = await tx
    .select({ id: bridges.id, name: bridges.name, connected: bridges.connected, lastSeenAt: bridges.lastSeenAt })
    .from(bridges)
    .where(and(eq(bridges.id, o.bridgeId), eq(bridges.orgId, o.orgId)))
    .for("update");
  if (!b) throw new Refusal("unauthorized", "this token's Bridge no longer exists");
  return b;
}

/** Deletes everything copied from one Bridge (a new epoch starts from nothing). */
async function clearCopy(tx: Tx, o: Owner) {
  for (const t of schema.COPIED_TABLES) await tx.execute(sql`delete from ${sql.identifier(t)} where bridge_id = ${o.bridgeId}`);
}

/** The newest stored event id of each event table: where the connector goes on from. */
async function position(tx: Tx, o: Owner): Promise<Position> {
  const r = await tx.execute<{ e: number; t: number }>(sql`
    select coalesce((select max(id) from events where bridge_id = ${o.bridgeId} and source = 'events'), 0)::int as e,
           coalesce((select max(id) from events where bridge_id = ${o.bridgeId} and source = 'ticket_events'), 0)::int as t`);
  return { events: r.rows[0].e, ticket_events: r.rows[0].t };
}

/**
 * The database was changed under a connected Bridge: no row yet, or one a save or a go back left with an empty epoch
 * (it keeps what the Bridge shares). A 409 would stop the connector for good, so it is asked for everything again.
 */
export const needsResync = (st: { epoch: string } | undefined) => !st || st.epoch === "";

/** Moves the Bridge to `epoch` (clearing its copy when it changes) and records the sending instance. */
async function enterEpoch(tx: Tx, o: Owner, epoch: string, instanceId: string, now: Date): Promise<boolean> {
  const [st] = await tx.select().from(ingestState).where(eq(ingestState.bridgeId, o.bridgeId));
  const fresh = !st || st.epoch !== epoch;
  if (fresh) await clearCopy(tx, o);
  if (!st || fresh || st.instanceId !== instanceId) {
    await tx
      .insert(ingestState)
      .values({ ...o, epoch, instanceId, updatedAt: now })
      .onConflictDoUpdate({ target: ingestState.bridgeId, set: { epoch, instanceId, updatedAt: now } });
  }
  return fresh;
}

const seen = (tx: Tx, o: Owner, connected: boolean, now: Date) =>
  tx.update(bridges).set({ connected, lastSeenAt: now }).where(and(eq(bridges.id, o.bridgeId), eq(bridges.orgId, o.orgId)));

/* ---------- hello ---------- */

export type HelloIn = { epoch: string; instance_id: string; torca_version?: string; policy?: { share?: string[]; requests?: string[]; host_actions?: boolean } };

/**
 * `takeoverS`: a connector instance not heard from for this long may be replaced by another one saying `hello` (one
 * push interval and a minute, from the workspace settings), so a crashed connector's replacement waits at most that.
 */
export async function hello(d: Db, o: Owner, m: HelloIn, now: Date, takeoverS = 90) {
  return d.transaction(async (tx) => {
    const b = await lockBridge(tx, o);
    const [st] = await tx.select().from(ingestState).where(eq(ingestState.bridgeId, o.bridgeId));
    // another instance is still sending with this token: refuse the newcomer until the first says bye or goes quiet
    if (st?.instanceId && st.instanceId !== m.instance_id && b.connected && b.lastSeenAt && now.getTime() - b.lastSeenAt.getTime() < takeoverS * 1000)
      throw new Refusal("other_instance", "another connector instance is sending with this token");
    const fresh = await enterEpoch(tx, o, m.epoch, m.instance_id, now);
    // what the Bridge shares besides state (e.g. "logs"): the log panel says so when logs are not shared
    const share = Array.isArray(m.policy?.share) ? m.policy.share.filter((x): x is string => typeof x === "string") : null;
    // its torca version: the queue screens say which version a Bridge needs when it sends no queues or plan
    const torcaVersion = typeof m.torca_version === "string" ? m.torca_version.slice(0, 40) : null;
    // what it runs now: only these names are ever signed for it (src/server/requests.ts); null = it did not say
    const requests = Array.isArray(m.policy?.requests) ? m.policy.requests.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 80)).slice(0, 100) : null;
    const hostActions = typeof m.policy?.host_actions === "boolean" ? m.policy.host_actions : null;
    await tx.update(ingestState).set({ share, torcaVersion, requests, hostActions }).where(eq(ingestState.bridgeId, o.bridgeId));
    await seen(tx, o, true, now);
    return { bridgeName: b.name, position: await position(tx, o), fresh };
  });
}

/* ---------- bye ---------- */

export async function bye(d: Db, o: Owner, now: Date) {
  await d.transaction(async (tx) => {
    await lockBridge(tx, o);
    await tx.update(ingestState).set({ instanceId: null, updatedAt: now }).where(eq(ingestState.bridgeId, o.bridgeId));
    await seen(tx, o, false, now);
  });
}

/* ---------- sync ---------- */

export type RecordIn = { kind: string; key: string; rev: string; as_of: string; data?: Record<string, unknown> };
export type RemovedIn = { kind: string; key: string };
export type EventIn = { table: string; id: number; time: string; type: string; ticket_id?: number | null; job_key?: string | null; actor?: string | null; data?: Record<string, unknown> };
export type SyncIn = { epoch: string; instance_id: string; records?: RecordIn[]; removed?: RemovedIn[]; events?: EventIn[] };
export type SyncCounts = { records: number; written: number; removed: number; events: number; stored_events: number; fresh: boolean };
/** `resync`: this database knows nothing of the Bridge, so it is asked to say hello and send everything again. */
export type SyncResult = { position: Position; counts: SyncCounts; resync: boolean };

/**
 * The state a run is stored with. The Bridge calls every ended run `finished` and says how it went in `outcome`; the
 * screens count and colour by `completed` and `failed`. A run without changes went well: a report ends that way.
 */
export function runState(state: string, outcome: string | null): string {
  if (state !== "finished" || !outcome) return state;
  if (outcome === "success" || outcome === "no_changes") return "completed";
  return outcome === "cancelled" || outcome === "declined" ? "cancelled" : "failed";
}

type D = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : null);
const num = (v: unknown) => (typeof v === "number" ? v : null);
const date = (v: unknown) => (typeof v === "string" ? new Date(v) : null);
/** Free text from the Bridge: a string with something in it, else null. */
const label = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
/** A link from outside is kept only when it is a plain web link: http or https, no user name or password. */
export function webUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password ? v.trim() : null;
  } catch {
    return null;
  }
}
const bad = (why: string) => new Refusal("bad_request", why);

/** `excluded.<column>` for every column but the key ones: an upsert that replaces the row. */
function replaceAll(table: PgTable, ...keep: string[]) {
  const set: Record<string, SQL> = {};
  for (const [prop, col] of Object.entries(getTableColumns(table))) if (!keep.includes(prop)) set[prop] = sql.raw(`excluded."${col.name}"`);
  return set;
}

/** One record → the row of its own table, or null for kinds kept in `records` only. */
function typedRow(o: Owner, r: RecordIn) {
  const x: D = r.data ?? {};
  const asOf = new Date(r.as_of);
  switch (r.kind) {
    case "host": {
      if (x.host !== r.key) throw bad(`host record ${r.key}: key and data.host differ`);
      const report = date(x.report_at);
      const age = report ? Math.max(0, Math.round((asOf.getTime() - report.getTime()) / 1000)) : null;
      const runners: RunnerJson[] = ((x.runners as D[] | undefined) ?? []).map((u) => ({
        name: String(u.name),
        available: Boolean(u.available),
        authenticated: typeof u.authenticated === "boolean" ? u.authenticated : null,
        auth_failed_at: str(u.auth_failed_at),
      }));
      const guards: GuardJson[] = ((x.guards as D[] | undefined) ?? []).map((g) => ({ name: String(g.name), ok: Boolean(g.ok), detail: str(g.detail) }));
      return {
        name: "hosts" as const,
        table: hosts,
        row: {
          ...o, name: r.key, accepting: Boolean(x.accepting), draining: Boolean(x.draining), slotsUsed: Number(x.slots_used),
          slotsLimit: Number(x.slots_limit), scratchFreeGb: num(x.disk_free_gb), reportAgeS: age, stale: age === null || age > HOST_STALE_S, runners, guards, seenAt: asOf,
        },
      };
    }
    case "queue":
      if (x.route !== r.key) throw bad(`queue record ${r.key}: key and data.route differ`);
      return { name: "routes" as const, table: routes, row: { ...o, route: r.key, unstarted: Number(x.unstarted ?? 0), seenAt: asOf } };
    case "ticket":
      if (String(x.id) !== r.key) throw bad(`ticket record ${r.key}: key and data.id differ`);
      return {
        name: "tickets" as const,
        table: tickets,
        row: {
          ...o, id: Number(x.id), state: String(x.state), title: str(x.title) ?? "", project: str(x.project) ?? "", priority: num(x.priority),
          tier: null, size: null, runs: num(x.runs) ?? 0, attempts: num(x.attempts) ?? 0, externalRef: null, afterIds: (x.after as number[] | undefined) ?? [],
          branch: str(x.branch), prUrl: str(x.pr_url), costUsd: num(x.cost_usd), flags: [] as string[],
          // where the ticket came from and the sets it is in; absent (an older Bridge) = null
          sourceSystem: label(x.source_system), sourceType: label(x.source_type), sourceId: label(x.source_id), sourceKey: label(x.source_key),
          sourceParent: label(x.source_parent), sourceUrl: webUrl(x.source_url), sourceRev: label(x.source_rev), group: label(x.group), release: label(x.release),
          // queues (after torca 1.5.4): absent on an older Bridge = null
          queue: label(x.queue), band: label(x.band), prioritySetBy: label(x.priority_set_by), prioritySetAt: date(x.priority_set_at),
          createdAt: date(x.created_at) ?? asOf, updatedAt: date(x.updated_at) ?? asOf, seenAt: asOf,
        },
      };
    case "tqueue": {
      if (x.id !== r.key) throw bad(`tqueue record ${r.key}: key and data.id differ`);
      const old: Record<string, string> = {};
      for (const [k, v] of Object.entries((x.old_names as D | undefined) ?? {})) if (typeof v === "string") old[k] = v;
      return {
        name: "tqueues" as const,
        table: tqueues,
        row: {
          ...o, id: r.key, name: String(x.name), priority: String(x.priority), weight: num(x.weight) ?? 1, sharePct: num(x.share_pct) ?? 0, maxRunning: num(x.max_running),
          route: str(x.route), isDefault: x.default === true, paused: x.paused === true, projects: ((x.projects as unknown[] | undefined) ?? []).filter((v): v is string => typeof v === "string"),
          running: num(x.running) ?? 0, ready: num(x.ready) ?? 0, held: num(x.held) ?? 0, changedAt: date(x.changed_at), changedBy: str(x.changed_by), deletedAt: date(x.deleted_at), closedAt: date(x.closed_at),
          oldNames: old, seenAt: asOf,
          tags: ((x.tags as unknown[] | undefined) ?? []).filter((v): v is string => typeof v === "string").slice(0, 10),
          inReview: num(x.in_review), blocked: num(x.blocked), stuck: num(x.stuck), needsAttention: x.needs_attention === true,
        },
      };
    }
    case "plan": {
      if (r.key !== "current") throw bad(`plan record ${r.key}: the key must be "current"`);
      // one row per ticket; a ticket twice in one plan keeps its last entry
      const byId = new Map<number, typeof planTickets.$inferInsert>();
      for (const t of (x.tickets as D[] | undefined) ?? []) {
        const id = Number(t.ticket_id);
        byId.set(id, {
          ...o, ticketId: id, project: str(t.project) ?? "", position: num(t.position), likelyHost: label(t.likely_host), wave: num(t.wave), etaS: num(t.eta_s),
          startsAt: date(t.starts_at), code: label(t.code), reason: label(t.reason)?.slice(0, 500) ?? null,
        });
      }
      return {
        name: "plans" as const,
        table: plans,
        row: { ...o, at: date(x.at) ?? asOf, horizonS: num(x.horizon_s) ?? 0, lookahead: num(x.lookahead) ?? 0, placed: num(x.placed) ?? 0, cut: x.cut === true, old: x.old === true, seenAt: asOf },
        tickets: [...byId.values()],
      };
    }
    case "run": {
      if (x.job_key !== r.key) throw bad(`run record ${r.key}: key and data.job_key differ`);
      const started = date(x.started_at);
      const ended = date(x.ended_at);
      return {
        name: "runs" as const,
        table: runs,
        row: {
          ...o, jobKey: r.key, runId: str(x.run_id) ?? r.key, ticketId: num(x.ticket_id), project: null as string | null, runner: str(x.runner), route: str(x.route),
          host: str(x.host), state: runState(String(x.state), str(x.outcome)), phase: str(x.phase), started,
          durationS: started && ended ? Math.max(0, Math.round((ended.getTime() - started.getTime()) / 1000)) : null, runUrl: null, seenAt: asOf,
        },
      };
    }
    case "sample": {
      const t = date(x.time);
      if (!t || x.time !== r.key) throw bad(`sample record ${r.key}: key and data.time differ`);
      return {
        name: "samples" as const,
        table: samples,
        row: {
          ...o, ts: t, slotsUsed: Number(x.slots_used ?? 0), slotsTotal: Number(x.slots_total ?? 0),
          hostsReporting: sql`(select count(*)::int from hosts where bridge_id = ${o.bridgeId} and not stale)` as unknown as number,
          ready: Number(x.waiting ?? 0), activeRuns: Number(x.running ?? 0), inReview: 0,
        },
      };
    }
    default:
      return null;
  }
}

/** Deletes the typed row of a removed record. */
async function removeTyped(tx: Tx, o: Owner, kind: string, key: string) {
  const b = o.bridgeId;
  switch (kind) {
    case "host":
      return tx.delete(hosts).where(and(eq(hosts.bridgeId, b), eq(hosts.name, key)));
    case "queue":
      return tx.delete(routes).where(and(eq(routes.bridgeId, b), eq(routes.route, key)));
    case "ticket":
      return /^\d{1,9}$/.test(key) ? tx.delete(tickets).where(and(eq(tickets.bridgeId, b), eq(tickets.id, Number(key)))) : undefined;
    case "tqueue":
      return tx.delete(tqueues).where(and(eq(tqueues.bridgeId, b), eq(tqueues.id, key)));
    case "plan":
      await tx.delete(planTickets).where(eq(planTickets.bridgeId, b));
      return tx.delete(plans).where(eq(plans.bridgeId, b));
    case "run":
      return tx.delete(runs).where(and(eq(runs.bridgeId, b), eq(runs.jobKey, key)));
    case "sample":
      return Number.isNaN(Date.parse(key)) ? undefined : tx.delete(samples).where(and(eq(samples.bridgeId, b), eq(samples.ts, new Date(key))));
  }
}

const KEY_COLS: Record<string, string[]> = { hosts: ["orgId", "bridgeId", "name"], routes: ["orgId", "bridgeId", "route"], tickets: ["orgId", "bridgeId", "id"], runs: ["orgId", "bridgeId", "jobKey"], samples: ["orgId", "bridgeId", "ts"], tqueues: ["orgId", "bridgeId", "id"], plans: ["orgId", "bridgeId"] };
const TARGET = { hosts: [hosts.bridgeId, hosts.name], routes: [routes.bridgeId, routes.route], tickets: [tickets.bridgeId, tickets.id], runs: [runs.bridgeId, runs.jobKey], samples: [samples.bridgeId, samples.ts], tqueues: [tqueues.bridgeId, tqueues.id], plans: [plans.bridgeId] };
/** Typed tables in the order they are written (a sample counts the hosts written before it). */
const ORDER = ["hosts", "routes", "tickets", "runs", "samples", "tqueues", "plans"] as const;

/** Pauses and budgets have no table of their own; the screens read them from sync_state, rebuilt from `records`. */
async function pausesAndBudgets(tx: Tx, o: Owner) {
  const rows = await tx
    .select({ kind: records.kind, data: records.data, asOf: records.asOf })
    .from(records)
    .where(and(eq(records.bridgeId, o.bridgeId), inArray(records.kind, ["pause", "budget"])))
    .orderBy(records.kind, records.key);
  const pauses: PauseJson[] = rows.filter((r) => r.kind === "pause" && r.data.active !== false).map((r) => r.data as PauseJson);
  const budgets: BudgetJson[] = rows
    .filter((r) => r.kind === "budget")
    .map(({ data: x, asOf }) => ({
      scope: String(x.scope), window: String(x.period), jobs: 0, max_jobs: null, usd: num(x.spent_usd) ?? 0, max_usd: num(x.limit_usd),
      window_start: asOf.toISOString(), window_end: str(x.resets_at) ?? asOf.toISOString(), reached: x.exceeded === true,
      resumes_at: x.exceeded === true ? str(x.resets_at) : null,
    }));
  return { pauses, budgets };
}

/**
 * One point a minute for the trend charts, counted from the copy just written, unless the call carries a `sample` record.
 * A second call in the same minute adds nothing.
 */
async function takeSample(tx: Tx, o: Owner, now: Date) {
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  await tx.execute(sql`
    insert into samples (org_id, bridge_id, ts, slots_used, slots_total, hosts_reporting, ready, active_runs, in_review)
    select ${o.orgId}, ${o.bridgeId}, ${minute}, h.used, h.total, h.n, t.ready, r.n, t.review
    from (select coalesce(sum(slots_used), 0)::int used, coalesce(sum(slots_limit), 0)::int total, count(*)::int n from hosts where bridge_id = ${o.bridgeId} and not stale) h,
         (select count(*) filter (where state = 'ready')::int ready, count(*) filter (where state = 'in_review')::int review from tickets where bridge_id = ${o.bridgeId}) t,
         (select count(*)::int n from runs where bridge_id = ${o.bridgeId} and state in ('running', 'pending', 'scheduled', 'cancelling', 'late')) r
    where not exists (select 1 from samples where bridge_id = ${o.bridgeId} and ts = ${minute})
    on conflict do nothing`);
}

export async function sync(d: Db, o: Owner, m: SyncIn, now: Date): Promise<SyncResult> {
  const t0 = Date.now();
  // last one wins within a call, as if sent in two calls; unknown kinds are ignored, not stored
  const byKey = new Map<string, RecordIn>();
  for (const r of m.records ?? []) {
    if (!KINDS[r.kind]) continue;
    byKey.set(`${r.kind}\u0000${r.key}`, r);
  }
  const incoming = [...byKey.values()];
  const removed = (m.removed ?? []).filter((r) => KINDS[r.kind]);
  // build every typed row before touching the database: a record that does not fit refuses the whole call
  const typed = new Map(incoming.map((r) => [`${r.kind}\u0000${r.key}`, typedRow(o, r)]));

  return d.transaction(async (tx) => {
    const b = await lockBridge(tx, o);
    const [st] = await tx.select().from(ingestState).where(eq(ingestState.bridgeId, o.bridgeId));
    // nothing of this call is stored, and the answer asks for everything again after a new hello
    if (!st || needsResync(st)) return { position: { events: 0, ticket_events: 0 }, counts: { records: 0, written: 0, removed: 0, events: 0, stored_events: 0, fresh: false }, resync: true };
    // only the instance that said hello may sync: none (after bye) means hello first
    if (!st.instanceId) throw new Refusal("other_instance", "say hello first: no connector instance is registered for this Bridge");
    if (st.instanceId !== m.instance_id) throw new Refusal("other_instance", "another connector instance is sending with this token");
    const fresh = await enterEpoch(tx, o, m.epoch, m.instance_id, now);

    // removals first, so a record sent again in the same call is kept
    let removedN = 0;
    for (const r of removed) {
      const it = and(eq(records.bridgeId, o.bridgeId), eq(records.kind, r.kind), eq(records.key, r.key));
      const gone = await tx.delete(records).where(it).returning({ k: records.key });
      removedN += gone.length;
      await removeTyped(tx, o, r.kind, r.key);
    }

    // records whose rev changed (or that are new): the upsert returns exactly those
    let changed: { kind: string; key: string }[] = [];
    if (incoming.length) {
      changed = await tx
        .insert(records)
        .values(incoming.map((r) => ({ ...o, kind: r.kind, key: r.key, rev: r.rev, asOf: new Date(r.as_of), data: r.data ?? {}, seenAt: now })))
        .onConflictDoUpdate({ target: [records.bridgeId, records.kind, records.key], set: replaceAll(records, "orgId", "bridgeId", "kind", "key"), setWhere: sql`${records.rev} is distinct from excluded.rev` })
        .returning({ kind: records.kind, key: records.key });
    }
    const groups = new Map<string, { table: PgTable; rows: object[] }>();
    for (const c of changed) {
      const t = typed.get(`${c.kind}\u0000${c.key}`);
      if (!t) continue;
      if (t.name === "plans") {
        // a plan replaces the Bridge's whole line: its tickets go and come with it
        await tx.delete(planTickets).where(eq(planTickets.bridgeId, o.bridgeId));
        for (let i = 0; i < t.tickets.length; i += 500) await tx.insert(planTickets).values(t.tickets.slice(i, i + 500));
      }
      const g: { table: PgTable; rows: object[] } = groups.get(t.name) ?? { table: t.table, rows: [] };
      g.rows.push(t.row);
      groups.set(t.name, g);
    }
    for (const name of ORDER) {
      const g = groups.get(name);
      if (!g) continue;
      await tx
        .insert(g.table)
        .values(g.rows as never[])
        .onConflictDoUpdate({ target: TARGET[name], set: replaceAll(g.table, ...KEY_COLS[name]) });
    }
    if (groups.has("tickets") || groups.has("runs")) {
      // a run's project is its ticket's (the run record does not carry it)
      await tx.execute(sql`
        update runs r set project = t.project from tickets t
        where r.bridge_id = ${o.bridgeId} and t.bridge_id = ${o.bridgeId} and t.id = r.ticket_id and r.project is distinct from t.project`);
    }

    // events: a repeat (same table and id in this epoch) is ignored
    let storedEvents = 0;
    const evs = m.events ?? [];
    for (let i = 0; i < evs.length; i += 250) {
      const part = evs.slice(i, i + 250);
      const ins = await tx
        .insert(events)
        .values(part.map((e) => ({ ...o, source: e.table, id: e.id, ts: new Date(e.time), kind: e.type, ticketId: e.ticket_id ?? null, jobKey: e.job_key ?? null, createdBy: e.actor ?? null, body: null, data: e.data ?? {} })))
        .onConflictDoNothing()
        .returning({ id: events.id });
      storedEvents += ins.length;
    }

    if (!incoming.some((r) => r.kind === "sample")) await takeSample(tx, o, now);

    // the Bridge's pass, for the freshness line; pauses and budgets only when one of them changed
    const touched = fresh || [...changed, ...removed].some((r) => r.kind === "pause" || r.kind === "budget");
    const pb = touched ? await pausesAndBudgets(tx, o) : null;
    await tx
      .insert(syncState)
      .values({ ...o, bridge: b.name, syncedAt: now, tookMs: Date.now() - t0, lastError: null, errorAt: null, pauses: pb?.pauses ?? [], budgets: pb?.budgets ?? [], budgetsAt: pb ? now : null })
      .onConflictDoUpdate({
        target: syncState.bridgeId,
        set: { bridge: b.name, syncedAt: now, tookMs: Date.now() - t0, lastError: null, errorAt: null, ...(pb ? { pauses: pb.pauses, budgets: pb.budgets, budgetsAt: now } : {}) },
      });
    await seen(tx, o, true, now);

    return {
      position: await position(tx, o),
      counts: { records: incoming.length, written: changed.length, removed: removedN, events: evs.length, stored_events: storedEvents, fresh },
      resync: false,
    };
  });
}
