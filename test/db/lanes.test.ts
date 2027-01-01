/**
 * "Next to start, by queue", a queue's Lines and its Activity against a real Postgres (`TEST_DATABASE_URL`, a throwaway database: its public schema is dropped
 * and rebuilt). Writes go through ingest (src/ingest/store.ts) with the role torca_ingest; reads through the functions
 * the screens use (src/db/queues.ts) with the role torca_app. Golden messages: test/contracts/cloud/. Made-up data only.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { laneCounts, laneTickets, laneWaiting } from "../../src/db/lanes.ts";
import { lineView, queueHistory } from "../../src/db/queues.ts";
import * as schema from "../../src/db/schema.ts";
import { workspace } from "../../src/db/workspace.ts";
import { hello, sync, type Owner, type RecordIn } from "../../src/ingest/store.ts";

const { bridges, workspaces } = schema;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");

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

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

const as = (org: string) => workspace(org, app as any); // eslint-disable-line @typescript-eslint/no-explicit-any

test("lanes: the first places per Bridge, gaps closed, running and gone tickets left out, counts by queue and code", async () => {
  const o = await newBridge("ws-lanes", "Lanes");
  await say(o);
  await push(o, [
    tqueue("q_fast", "fast", { priority: "high" }),
    tqueue("q_def", "default", { default: true }),
    tqueue("q_gone", "nightly", { deleted_at: "2026-12-15T10:00:00Z" }),
    ...Array.from({ length: 16 }, (_, i) => ticket(i + 1, "ready", { queue: i % 2 ? "q_def" : "q_fast" })),
    ticket(30, "running"),
    ticket(31, "ready", { queue: "q_gone" }),
    ticket(32, "ready", { queue: "q_fast" }),
    ticket(33, "ready", { queue: "q_def" }),
    plan([
      { ticket_id: 30, project: "web", position: 1 }, // already running
      { ticket_id: 99, project: "web", position: 2 }, // gone from the copy
      { ticket_id: 31, project: "web", position: 3, starts_at: "2026-12-16T10:05:00Z" }, // its queue was deleted since
      ...Array.from({ length: 16 }, (_, i) => ({ ticket_id: i + 1, project: "web", position: 5 + i * 2 })), // gaps
      { ticket_id: 32, project: "web", code: "after", reason: "waits for #1" },
      { ticket_id: 33, project: "web", code: "cap", reason: "queue default is at its limit of 2" },
    ]),
  ]);
  const w = as("ws-lanes");
  const t = await laneTickets(w, 12);
  assert.equal(t.length, 12);
  assert.deepEqual(t.slice(0, 3).map((x) => [x.id, x.position, x.rank, x.queue]), [[31, 3, 1, "q_gone"], [1, 5, 2, "q_fast"], [2, 7, 3, "q_def"]]);
  assert.ok(!t.some((x) => x.id === 30 || x.id === 99));
  const c = await laneCounts(w);
  const n = (queue: string, inLine: boolean, code: string | null = null) => c.find((x) => x.queue === queue && x.inLine === inLine && x.code === code);
  assert.equal(n("q_fast", true)?.n, 8);
  assert.equal(n("q_def", true)?.n, 8);
  assert.equal(n("q_gone", true)?.n, 1);
  assert.deepEqual([n("q_fast", false, "after")?.n, n("q_fast", false, "after")?.reason], [1, "waits for #1"]);
  assert.equal(n("q_def", false, "cap")?.reason, "queue default is at its limit of 2");

  // several Bridges in one workspace: each its own ranks
  const o2 = await newBridge("ws-lanes", "Lanes two");
  await say(o2);
  await push(o2, [tqueue("q_fast", "fast"), ticket(1, "ready"), plan([{ ticket_id: 1, project: "web", position: 7 }])]);
  const t2 = (await laneTickets(w, 12)).filter((x) => x.bridgeId === o2.bridgeId);
  assert.deepEqual(t2.map((x) => [x.id, x.position, x.rank]), [[1, 7, 1]]);
});

test("another workspace's plan, tickets, events and requests are never seen", async () => {
  const mine = await newBridge("ws-a", "A");
  const theirs = await newBridge("ws-b", "B");
  for (const o of [mine, theirs]) {
    await say(o);
    await push(o, [tqueue("q_fast", "fast"), ticket(1, "ready"), ticket(2, "ready"), plan([{ ticket_id: 1, project: "web", position: 1 }])]);
  }
  const a = as("ws-a");
  assert.ok((await laneTickets(a)).every((x) => x.bridgeId === mine.bridgeId));
  assert.ok((await laneCounts(a)).every((x) => x.bridgeId === mine.bridgeId));
  // their event and request, even with my queue id and their Bridge id
  await owner.insert(schema.events).values({ orgId: "ws-b", bridgeId: theirs.bridgeId, source: "events", id: 1, ts: NOW, kind: "cloud.queue_set", data: { queue_id: "q_fast", request_id: "r_b" } });
  assert.equal((await queueHistory(a, { bridgeId: theirs.bridgeId, id: "q_fast" }, 1)).total, 0);
  await owner.insert(schema.events).values({ orgId: "ws-a", bridgeId: mine.bridgeId, source: "events", id: 1, ts: NOW, kind: "cloud.queue_set", data: { queue_id: "q_fast", request_id: "r_b" } });
  const base = { name: "queue.set", args: { queue: "q_fast" }, expect: {}, askedBy: "user_x", createdAt: NOW, expiresAt: NOW, signed: "x", state: "done" };
  await owner.insert(schema.requests).values({ ...base, id: "r_b", orgId: "ws-b", bridgeId: theirs.bridgeId, result: { result: { old: { weight: 1 }, new: { weight: 9 } } } });
  const h = await queueHistory(a, { bridgeId: mine.bridgeId, id: "q_fast" }, 1);
  assert.equal(h.total, 1);
  assert.equal(h.rows[0].result, null, "a request of another workspace is not joined, even by its id");
});

test("activity: newest first, paged, with the request asked here", async () => {
  const o = await newBridge("ws-act", "Act");
  await say(o);
  await push(o, [tqueue("q_fast", "fast")]);
  await owner.insert(schema.events).values(
    Array.from({ length: 30 }, (_, i) => ({ orgId: "ws-act", bridgeId: o.bridgeId, source: "events", id: i + 1, ts: new Date(NOW.getTime() - i * 60_000), kind: "cloud.queue_set", data: { queue_id: "q_fast", request_id: `r_${i}`, requested_by: "cloud:mem_1" } })),
  );
  await owner.insert(schema.requests).values({ id: "r_0", orgId: "ws-act", bridgeId: o.bridgeId, name: "queue.set", args: { queue: "q_fast" }, expect: {}, askedBy: "user_x", createdAt: NOW, expiresAt: NOW, signed: "x", state: "done", result: { result: { old: { weight: 1 }, new: { weight: 2 } } } });
  const w = as("ws-act");
  const p1 = await queueHistory(w, { bridgeId: o.bridgeId, id: "q_fast" }, 1, 25);
  assert.deepEqual([p1.total, p1.rows.length, p1.pages], [30, 25, 2]);
  assert.equal(p1.rows[0].id, 1);
  assert.deepEqual((p1.rows[0].result as { result: unknown }).result, { old: { weight: 1 }, new: { weight: 2 } });
  assert.equal(p1.rows[1].result, null);
  assert.equal((await queueHistory(w, { bridgeId: o.bridgeId, id: "q_fast" }, 2, 25)).rows.length, 5);
});

const run = (key: string, ticket: number, state: string, host: string | null, more: Record<string, unknown> = {}) =>
  rec("run", key, { job_key: key, run_id: key, ticket_id: ticket, state, host, started_at: host ? "2026-12-16T09:30:00Z" : null, ...more });

test("waiting for a machine: next, not running; counts add up; a host takes it; a retry with an older finished run; never mixed", async () => {
  const o = await newBridge("ws-wait", "Wait");
  const o2 = await newBridge("ws-wait", "Wait two");
  const other = await newBridge("ws-wait-other", "Other");
  for (const x of [o, o2, other]) await say(x);
  const base = () => [tqueue("q_fast", "fast"), ticket(1, "ready", { queue: "q_fast" }), plan([{ ticket_id: 1, project: "web", position: 1 }])];
  await push(o, [
    ...base(),
    ticket(10, "claimed", { updated_at: "2026-12-16T09:00:00Z" }), run("j10", 10, "scheduled", null), // no host yet
    ticket(11, "claimed", { updated_at: "2026-12-16T08:00:00Z" }), run("j11", 11, "pending", null), // older: first
    ticket(12, "running"), run("j12", 12, "running", "m1"), // on a machine
    ticket(13, "claimed"), // handed out, no run in the copy yet: stays running
    ticket(14, "claimed", { updated_at: "2026-12-16T09:10:00Z" }), run("j14a", 14, "finished", "m1"), run("j14b", 14, "pending", null), // retry: older finished run on a host
    ticket(15, "running"), run("j15a", 15, "scheduled", null), run("j15b", 15, "running", "m1"), // one of two runs on a host
    ticket(20, "held"),
  ]);
  // same ids on another Bridge of the workspace, and in another workspace: never mixed
  await push(o2, [tqueue("q_fast", "fast"), ticket(10, "running"), run("j10", 10, "running", "m2"), ticket(11, "ready")]);
  await push(other, [tqueue("q_fast", "fast"), ticket(10, "claimed"), run("j10", 10, "scheduled", null), ticket(12, "claimed"), run("j12", 12, "scheduled", null)]);

  const w = as("ws-wait");
  const v = await lineView(w, {});
  assert.deepEqual(v.next.rows.map((r) => [r.bridgeId === o.bridgeId, r.ticketId, Boolean(r.waitsForMachine)]), [[true, 11, true], [true, 10, true], [true, 14, true], [true, 1, false]]);
  // running: 12, 13, 15 and the other Bridge's 10; waiting for a machine: 10, 11, 14; planned: 1; its ready 11 is not in line. Before: running 7 + next 1.
  assert.deepEqual(v.counts, { running: 4, next: 4, waiting: 1, held: 1 });
  assert.equal(v.counts.running + v.counts.next, 7 + 1);
  const lw = await laneWaiting(w);
  assert.deepEqual(lw.map((x) => [x.bridgeId === o.bridgeId, x.id]), [[true, 11], [true, 10], [true, 14]]);

  // a host takes ticket 10: it is running now, not next
  await push(o, [run("j10", 10, "running", "m1")]);
  const v2 = await lineView(w, {});
  assert.deepEqual(v2.next.rows.map((r) => r.ticketId), [11, 14, 1]);
  assert.deepEqual([v2.counts.running, v2.counts.next], [5, 3]);

  // the other workspace sees only its own two
  const vo = await lineView(as("ws-wait-other"), {});
  assert.deepEqual(vo.next.rows.map((r) => r.ticketId), [10, 12]);
  assert.equal(vo.counts.running, 0);
});

test("the line pages over waiting tickets first, then the planned ones", async () => {
  const o = await newBridge("ws-wait-page", "Page");
  await say(o);
  await push(o, [
    tqueue("q_fast", "fast"),
    ...Array.from({ length: 8 }, (_, i) => [ticket(100 + i, "claimed", { updated_at: `2026-12-16T08:0${i}:00Z` }), run(`p${i}`, 100 + i, "pending", null)]).flat(),
    ...Array.from({ length: 6 }, (_, i) => ticket(i + 1, "ready", { queue: "q_fast" })),
    plan(Array.from({ length: 6 }, (_, i) => ({ ticket_id: i + 1, project: "web", position: i + 1 }))),
  ]);
  const w = as("ws-wait-page");
  const p1 = await lineView(w, {});
  assert.deepEqual([p1.next.total, p1.next.rows.length, p1.next.rows.filter((r) => r.waitsForMachine).length], [14, 10, 8]);
  assert.deepEqual(p1.next.rows.slice(8).map((r) => r.ticketId), [1, 2]);
  const p2 = await lineView(w, { page: "2" });
  assert.deepEqual(p2.next.rows.map((r) => r.ticketId), [3, 4, 5, 6]);
});
