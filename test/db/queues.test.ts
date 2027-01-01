/**
 * Queues and the plan against a real Postgres (`TEST_DATABASE_URL`, a throwaway database: its public schema is dropped
 * and rebuilt). Writes go through ingest (src/ingest/store.ts) with the role torca_ingest; reads through the functions
 * the screens use (src/db/queues.ts) with the role torca_app. Golden messages: test/contracts/cloud/. Made-up data only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { findQueue, heldPage, lineView, likelyNextByHost, queueHistory, queueLine, queuePages, queueRows, queueSupport, runningByHost, queueProjects, ticketPlace, usualTimes } from "../../src/db/queues.ts";
import { ticketCounts } from "../../src/db/lists.ts";
import { setRows } from "../../src/db/sets.ts";
import * as schema from "../../src/db/schema.ts";
import { workspace } from "../../src/db/workspace.ts";
import { hello, sync, type Owner, type RecordIn } from "../../src/ingest/store.ts";

const { bridges, workspaces, DEFAULT_WORKSPACE_ID } = schema;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;
const NOW = new Date("2026-12-16T10:00:30Z");
const EPOCH = "01JFX3Q5ZK0000000000000000";
const INSTANCE = "ci_01JFX4";

async function newBridge(org: string, name: string): Promise<Owner> {
  await owner.insert(workspaces).values({ id: org, name: org }).onConflictDoNothing();
  const [b] = await owner.insert(bridges).values({ orgId: org, name }).returning({ id: bridges.id });
  return { orgId: org, bridgeId: b.id };
}
const say = (o: Owner, version = "1.6.0", epoch = EPOCH) => hello(ingest as any, o, { epoch, instance_id: INSTANCE, torca_version: version }, NOW); // eslint-disable-line @typescript-eslint/no-explicit-any
const push = (o: Owner, records: RecordIn[], removed: { kind: string; key: string }[] = [], epoch = EPOCH) =>
  sync(ingest as any, o, { epoch, instance_id: INSTANCE, records, removed }, NOW); // eslint-disable-line @typescript-eslint/no-explicit-any

const at = "2026-12-16T10:00:00Z";
let revN = 0;
const rec = (kind: string, key: string, data: Record<string, unknown>): RecordIn => ({ kind, key, rev: `r${++revN}`, as_of: at, data });
const ticket = (id: number, state: string, more: Record<string, unknown> = {}) =>
  rec("ticket", String(id), { id, state, project: "web", title: `Ticket ${id}`, updated_at: `2026-12-16T09:${String(10 + (id % 40)).padStart(2, "0")}:00Z`, queue: "q_fast", ...more });
const tqueue = (id: string, name: string, more: Record<string, unknown> = {}) =>
  rec("tqueue", id, { id, name, priority: "normal", weight: 1, share_pct: 50, projects: ["web"], running: 0, ready: 0, held: 0, ...more });
const plan = (tickets: Record<string, unknown>[], more: Record<string, unknown> = {}) => rec("plan", "current", { at: "2026-12-16T09:59:30Z", placed: tickets.length, tickets, ...more });
const ws = () => workspace(DEFAULT_WORKSPACE_ID, app as any); // eslint-disable-line @typescript-eslint/no-explicit-any

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("the golden plan, tqueue and the new ticket and project fields are stored typed", async () => {
  const o = await newBridge(DEFAULT_WORKSPACE_ID, "Golden");
  await say(o);
  const g = golden("sync");
  await push(o, g.records);
  const one = async (q: ReturnType<typeof sql>) => (await owner.execute(q)).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const q = await one(sql`select * from tqueues where bridge_id = ${o.bridgeId}`);
  assert.deepEqual([q.id, q.name, q.priority, q.weight, q.share_pct, q.max_running, q.is_default, q.projects, q.running, q.ready], ["q_7fk2mz", "fast-lane", "high", 2, 66.7, 3, false, ["web"], 1, 2]);
  assert.deepEqual(q.old_names, { "brisk-otter": "2027-01-15T09:58:00Z" });
  const t = await one(sql`select queue, band, priority_set_by from tickets where bridge_id = ${o.bridgeId} and id = 42`);
  assert.deepEqual([t.queue, t.band, t.priority_set_by], ["q_7fk2mz", "low", "cloud:mem_3Fq9"]);
  const p = await one(sql`select * from plans where bridge_id = ${o.bridgeId}`);
  assert.deepEqual([p.old, p.cut, p.placed, p.lookahead], [false, false, 2, 2]);
  const n = await one(sql`select count(*)::int n from plan_tickets where bridge_id = ${o.bridgeId}`);
  assert.equal(n.n, (g.records.find((r: RecordIn) => r.kind === "plan").data.tickets as unknown[]).length);
  const s = await one(sql`select torca_version from ingest_state where bridge_id = ${o.bridgeId}`);
  assert.equal(s.torca_version, "1.6.0");
  // the project's queue stays in records (a small list read whole)
  const pr = await one(sql`select data->>'queue' q from records where bridge_id = ${o.bridgeId} and kind = 'project'`);
  assert.equal(pr.q, "q_7fk2mz");
});

test("line, waiting, held; a planned ticket that is gone or already running is left out; unknown members are kept", async () => {
  const o = await newBridge("ws-line", "Line");
  await say(o);
  await push(o, [
    tqueue("q_fast", "fast", { default: false }),
    tqueue("q_def", "default", { default: true, projects: [] }),
    ...[1, 2, 3, 4, 5].map((i) => ticket(i, "ready")),
    ticket(6, "running"),
    ticket(7, "held"),
    ticket(8, "held", { queue: "q_def" }),
    plan(
      [
        { ticket_id: 1, project: "web", position: 1, likely_host: "worker-1", starts_at: "2026-12-16T10:05:00Z", later_member: 1 },
        { ticket_id: 6, project: "web", position: 2, likely_host: "worker-1" }, // already running
        { ticket_id: 99, project: "web", position: 3, likely_host: "worker-2" }, // gone from the copy
        { ticket_id: 2, project: "web", position: 4, likely_host: "worker-2" },
        { ticket_id: 3, project: "web", reason: "queue fast at its limit", code: "queue_full" },
      ],
      { lookahead: 4, unknown_top: "x" },
    ),
  ]);
  const w = workspace("ws-line", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = await lineView(w, {});
  assert.deepEqual(v.next.rows.map((r) => r.ticketId), [1, 2]);
  assert.deepEqual(v.next.rows.map((r) => r.position), [1, 4]);
  // every ready ticket is in one of the two lists, also those the plan does not name (4 and 5)
  assert.deepEqual(v.waiting.rows.map((r) => [r.ticketId, r.reason]).sort(), [[3, "queue fast at its limit"], [4, null], [5, null]]);
  assert.deepEqual(v.counts, { running: 1, next: 2, waiting: 3, held: 2 });
  assert.equal(v.fromTickets, false);
  // queue filter
  assert.equal((await lineView(w, { queues: [{ bridgeId: o.bridgeId, id: "q_def" }] })).counts.held, 1);
  assert.equal((await lineView(w, { queues: [{ bridgeId: o.bridgeId, id: "q_def" }] })).next.total, 0);
  assert.deepEqual((await lineView(w, { queues: [] })).counts, { running: 0, next: 0, waiting: 0, held: 0 }, "an unknown queue matches nothing");
  // likely next per machine skips the gone and the running ticket
  assert.deepEqual((await likelyNextByHost(w)).map((r) => [r.host, r.ticketId]), [["worker-1", 1], ["worker-2", 2]]);
  // the ticket panel: a running ticket has no place, whatever the plan says
  assert.equal((await ticketPlace(w, { bridgeId: o.bridgeId, id: 6, queue: "q_fast", state: "running" })).plan, null);
  const tp = await ticketPlace(w, { bridgeId: o.bridgeId, id: 1, queue: "q_fast", state: "ready" });
  assert.equal(tp.plan?.position, 1);
  assert.equal(tp.queue?.name, "fast");
  // a queue's line per project
  assert.deepEqual((await queueLine(w, { bridgeId: o.bridgeId, id: "q_fast" })).map((g) => [g.project, g.total]), [["web", 2]]);

  // an old plan and then an empty plan replace the line whole
  await push(o, [plan([{ ticket_id: 1, project: "web", position: 1 }], { old: true })]);
  const old = await lineView(w, {});
  assert.equal(old.heads[0].old, true);
  assert.equal(old.next.total, 1);
  await push(o, [plan([])]);
  const none = await lineView(w, {});
  assert.deepEqual([none.next.total, none.waiting.total, none.fromTickets], [0, 5, false]);
});

test("a removed tqueue and plan go; a Bridge that never sends them shows the ready tickets", async () => {
  const o = await newBridge("ws-old", "Old");
  await say(o, "1.5.3");
  // an older Bridge: tickets without queue fields, no tqueue, no plan
  await push(o, [rec("ticket", "1", { id: 1, state: "ready", project: "api", title: "a", priority: 5 }), rec("ticket", "2", { id: 2, state: "ready", project: "api", title: "b", priority: 9 })]);
  const w = workspace("ws-old", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = await lineView(w, {});
  assert.equal(v.fromTickets, true);
  assert.deepEqual(v.waiting.rows.map((r) => r.ticketId), [2, 1], "highest priority first");
  assert.deepEqual((await queueSupport(w)).map((s) => [s.version, s.plan, s.queues]), [["1.5.3", false, false]]);
  const [t] = await app.select().from(schema.tickets).where(eq(schema.tickets.bridgeId, o.bridgeId)).limit(1);
  assert.equal(t.queue, null);

  // upgraded: a queue and a plan, then both removed
  await say(o, "1.6.0");
  await push(o, [tqueue("q_a", "a"), plan([{ ticket_id: 1, project: "api", position: 1 }])]);
  assert.equal((await queueRows(w)).length, 1);
  await push(o, [], [{ kind: "tqueue", key: "q_a" }, { kind: "plan", key: "current" }]);
  assert.equal((await queueRows(w)).length, 0);
  assert.equal((await lineView(w, {})).heads.length, 0);
  assert.equal((await owner.execute(sql`select count(*)::int n from plan_tickets where bridge_id = ${o.bridgeId}`)).rows[0].n, 0);
});

test("a new epoch clears queues and the plan", async () => {
  const o = await newBridge("ws-epoch", "Epoch");
  await say(o);
  await push(o, [tqueue("q_a", "a"), ticket(1, "ready"), plan([{ ticket_id: 1, project: "web", position: 1 }])]);
  await say(o, "1.6.0", "01JFX3Q5ZK0000000000000001");
  await push(o, [], [], "01JFX3Q5ZK0000000000000001");
  for (const t of ["tqueues", "plans", "plan_tickets"]) assert.equal((await owner.execute(sql`select count(*)::int n from ${sql.identifier(t)} where bridge_id = ${o.bridgeId}`)).rows[0].n, 0, t);
});

test("queues by name, id or an earlier name; deleted ones last; history and held paged", async () => {
  const o = await newBridge("ws-names", "Names");
  await say(o);
  await push(o, [
    tqueue("q_new", "overnight", { priority: "low", old_names: { nightly: "2027-01-01T00:00:00Z", ancient: "2026-01-01T00:00:00Z" } }),
    tqueue("q_hi", "rush", { priority: "high" }),
    tqueue("q_shut", "sealed", { closed_at: "2026-12-15T10:00:00Z", origin: "handover" }),
    tqueue("q_gone", "old", { deleted_at: "2026-12-15T10:00:00Z" }),
    ...Array.from({ length: 23 }, (_, i) => ticket(100 + i, "held", { queue: "q_new" })),
  ]);
  await ingest.insert(schema.events).values(
    Array.from({ length: 12 }, (_, i) => ({ orgId: "ws-names", bridgeId: o.bridgeId, source: "events", id: i + 1, ts: new Date(NOW.getTime() - i * 60_000), kind: "cloud.queue_set", data: { queue_id: "q_new", changed: true } })),
  );
  const w = workspace("ws-names", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual((await queueRows(w)).map((q) => [q.name, q.closedAt?.toISOString() ?? null]), [["rush", null], ["overnight", null], ["sealed", "2026-12-15T10:00:00.000Z"], ["old", null]]);
  assert.deepEqual(await findQueue(w, "overnight", NOW).then((f) => [f?.queue.id, f?.moved]), ["q_new", false]);
  assert.deepEqual(await findQueue(w, "q_new", NOW).then((f) => [f?.queue.name, f?.moved]), ["overnight", true]);
  assert.deepEqual(await findQueue(w, "nightly", NOW).then((f) => [f?.queue.name, f?.moved]), ["overnight", true]);
  assert.equal(await findQueue(w, "ancient", NOW), null, "an earlier name past its time finds nothing");
  const h = await queueHistory(w, { bridgeId: o.bridgeId, id: "q_new" }, "2");
  assert.deepEqual([h.total, h.page, h.pages, h.rows.length], [12, 2, 2, 2]);
  const held = await heldPage(w, { queues: [{ bridgeId: o.bridgeId, id: "q_new" }], page: "3" });
  assert.deepEqual([held.total, held.page, held.rows.length], [23, 3, 3]);
  assert.equal((await heldPage(w, { queues: [{ bridgeId: o.bridgeId, id: "q_new" }], page: "99" })).page, 3, "a page past the end is the last");
});

test("two Bridges: each line keeps its order, one without a plan loses no ticket, a shared queue name means both", async () => {
  const a = await newBridge("ws-two", "North");
  const b = await newBridge("ws-two", "South");
  await say(a, "1.5.4");
  await say(b, "1.5.3");
  // the same ticket numbers and the same queue name on both; only North sends a plan
  await push(a, [tqueue("q_a", "default", { default: true }), ...[1, 2, 3].map((i) => ticket(i, "ready", { queue: "q_a" })), ticket(9, "held", { queue: "q_a" }), plan([{ ticket_id: 2, project: "web", position: 1 }, { ticket_id: 1, project: "web", position: 2 }, { ticket_id: 3, project: "web", reason: "paused" }])]);
  await push(b, [tqueue("q_b", "default", { default: true }), ...[1, 2].map((i) => ticket(i, "ready", { queue: "q_b" })), ticket(9, "held", { queue: "q_b" })]);
  const w = workspace("ws-two", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = await lineView(w, {});
  assert.deepEqual(v.counts, { running: 0, next: 2, waiting: 3, held: 2 }, "next and waiting add up to the 5 ready tickets");
  assert.deepEqual(v.waiting.rows.filter((r) => r.bridgeId === b.bridgeId).map((r) => r.ticketId).sort(), [1, 2]);
  assert.deepEqual((await queueSupport(w)).map((s) => [s.name, s.plan, s.queues]), [["North", true, true], ["South", false, true]]);
  // both Bridges plan: one whole line after the other, never 1, 1, 2, 2
  await push(b, [plan([{ ticket_id: 1, project: "web", position: 1 }, { ticket_id: 2, project: "web", position: 2 }])]);
  const both = await lineView(w, {});
  const lines = Map.groupBy(both.next.rows, (r) => r.bridgeId);
  assert.deepEqual(both.next.rows.map((r) => r.position), [1, 2, 1, 2]);
  assert.deepEqual(lines.get(a.bridgeId)?.map((r) => r.ticketId), [2, 1]);
  // the filter by a shared name: both queues; one queue's own page: only its Bridge
  const rows = await queueRows(w);
  assert.equal((await lineView(w, { queues: rows.map((q) => ({ bridgeId: q.bridgeId, id: q.id })) })).next.total, 4);
  assert.deepEqual((await heldPage(w, { queues: [{ bridgeId: b.bridgeId, id: "q_b" }] })).rows.map((r) => r.bridgeId), [b.bridgeId]);
  assert.equal((await heldPage(w, { queues: [{ bridgeId: b.bridgeId, id: "q_a" }] })).total, 0, "an id of another Bridge");
  // two queues of one name have two addresses
  assert.deepEqual([...queuePages(rows).values()].sort(), [`default@${a.bridgeId}`, `default@${b.bridgeId}`].sort());
  const south = await findQueue(w, `default@${b.bridgeId}`, NOW);
  assert.deepEqual([south?.queue.id, south?.moved], ["q_b", false]);
  const bare = await findQueue(w, "default", NOW);
  assert.deepEqual([bare?.moved, bare?.page], [true, `default@${bare?.queue.bridgeId}`]);
  assert.equal(await findQueue(w, "default@nonsense", NOW), null);
});

test("another workspace's queues, plan and tickets are never seen", async () => {
  const a = await newBridge("ws-a", "A");
  const b = await newBridge("ws-b", "B");
  for (const o of [a, b]) {
    await say(o);
    await push(o, [tqueue("q_same", "same"), ticket(1, "ready", { queue: "q_same" }), ticket(2, "held", { queue: "q_same" }), plan([{ ticket_id: 1, project: "web", position: 1, likely_host: "worker-1" }])]);
  }
  await ingest.insert(schema.events).values({ orgId: "ws-b", bridgeId: b.bridgeId, source: "events", id: 1, ts: NOW, kind: "cloud.queue_set", data: { queue_id: "q_same" } });
  const wa = workspace("ws-a", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const v = await lineView(wa, {});
  assert.deepEqual([v.heads.length, v.next.total, v.held.total], [1, 1, 1]);
  assert.ok(v.next.rows.every((r) => r.bridgeId === a.bridgeId));
  assert.deepEqual((await queueRows(wa)).map((q) => q.bridgeId), [a.bridgeId]);
  assert.equal((await findQueue(wa, "same"))?.queue.bridgeId, a.bridgeId);
  assert.ok((await likelyNextByHost(wa)).every((r) => r.bridgeId === a.bridgeId));
  assert.equal((await queueSupport(wa)).length, 1);
  // B's queue asked for through A's workspace, with B's Bridge id: nothing
  assert.equal((await queueHistory(wa, { bridgeId: b.bridgeId, id: "q_same" }, 1)).total, 0);
  assert.equal((await queueLine(wa, { bridgeId: b.bridgeId, id: "q_same" })).length, 0);
  assert.equal((await ticketPlace(wa, { bridgeId: b.bridgeId, id: 1, queue: "q_same", state: "ready" })).plan, null);
  // and a workspace with nothing sees nothing
  await owner.insert(workspaces).values({ id: "nobody", name: "nobody" }).onConflictDoNothing();
  const wn = workspace("nobody", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual([(await lineView(wn, {})).counts, (await queueRows(wn)).length], [{ running: 0, next: 0, waiting: 0, held: 0 }, 0]);
  assert.equal(await findQueue(wa, `same@${b.bridgeId}`), null, "B's queue by its address");
  void ws;
});

test("slots: what runs on each worker, oldest start first, and the usual time of its project", async () => {
  const o = await newBridge("ws-slots", "Slots");
  const other = await newBridge("ws-slots-2", "Other");
  const at = (m: number) => new Date(Date.UTC(2026, 11, 16, 10, m));
  const run = (b: Owner, org: string, jobKey: string, more: Partial<typeof schema.runs.$inferInsert>) => ({ orgId: org, bridgeId: b.bridgeId, jobKey, runId: jobKey, state: "finished", seenAt: at(0), ...more });
  await owner.insert(schema.runs).values([
    run(o, "ws-slots", "now-2", { state: "running", host: "w1", project: "web", ticketId: 2, started: at(5), phase: "agent_running" }),
    run(o, "ws-slots", "now-1", { state: "running", host: "w1", project: "web", ticketId: 1, started: at(1) }),
    run(o, "ws-slots", "now-3", { state: "running", host: "w2", project: "api", ticketId: 3, started: at(3) }),
    // web: the median of 600, 900 and 3000; a merge test (no ticket) does not count
    ...[600, 900, 3000].map((d, i) => run(o, "ws-slots", `old-${i}`, { project: "web", ticketId: 10 + i, durationS: d, started: at(0) })),
    run(o, "ws-slots", "merge", { project: "web", durationS: 5, started: at(0) }),
    // api: two finished runs say nothing; docs runs nothing now
    ...[1, 2].map((i) => run(o, "ws-slots", `api-${i}`, { project: "api", ticketId: 20 + i, durationS: 60, started: at(0) })),
    ...[1, 2, 3].map((i) => run(o, "ws-slots", `docs-${i}`, { project: "docs", ticketId: 30 + i, durationS: 60, started: at(0) })),
    // another workspace with a project of the same name
    ...[1, 2, 3].map((i) => run(other, "ws-slots-2", `x-${i}`, { project: "web", ticketId: i, durationS: 7, started: at(0) })),
  ]);
  const w = workspace("ws-slots", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual((await runningByHost(w)).map((r) => [r.host, r.jobKey, r.project, r.phase]), [["w1", "now-1", "web", null], ["w1", "now-2", "web", "agent_running"], ["w2", "now-3", "api", null]]);
  assert.deepEqual([...(await usualTimes(w))], [[`${o.bridgeId}/web`, 900]]);
});

test("a chosen Bridge narrows every read to it, hand-written SQL included; another workspace's Bridge shows nothing", async () => {
  const a = await newBridge("ws-pick", "North");
  const b = await newBridge("ws-pick", "South");
  const other = await newBridge("ws-pick-2", "Other");
  for (const [o, project] of [[a, "north"], [b, "south"], [other, "other"]] as const) {
    await say(o);
    await push(o, [tqueue("q_same", "same", { projects: [project] }), ticket(1, "ready", { queue: "q_same", project, group: "story-1" }), plan([{ ticket_id: 1, project, position: 1 }])]);
  }
  const pick = (bridge?: string) => workspace("ws-pick", app as any, bridge); // eslint-disable-line @typescript-eslint/no-explicit-any
  const seen = async (w: ReturnType<typeof pick>) => [
    (await queueRows(w)).length, (await lineView(w, {})).next.total, (await queueSupport(w)).length, (await ticketCounts(w, {})).ready ?? 0,
    (await queueProjects(w)).map((p) => p.project).sort().join(), (await setRows(w, { kind: "group" })).rows.length,
  ];
  assert.deepEqual(await seen(pick()), [2, 2, 2, 2, "north,south", 2]);
  assert.deepEqual(await seen(pick(b.bridgeId)), [1, 1, 1, 1, "south", 1]);
  assert.deepEqual(await seen(pick(other.bridgeId)), [0, 0, 0, 0, "", 0]);
});
