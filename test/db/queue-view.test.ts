/**
 * What the queue screens read about tickets (src/db/queue-view.ts) against a real Postgres (`TEST_DATABASE_URL`, a
 * throwaway database: its public schema is dropped and rebuilt). Writes go through ingest with the role torca_ingest;
 * reads with the role torca_app, scoped to a workspace as the screens do. Made-up data only.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { doneAmong, needsYou, openTickets, queueGroups, queueStats, queueTickets } from "../../src/db/queue-view.ts";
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

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});


const KNOWN = ["blocked", "held", "claimed", "running", "in_review", "ready", "retry", "done", "completed", "cancelled"];
const t = (id: number, state: string, more: Record<string, unknown> = {}) => ticket(id, state, { created_at: `2026-12-15T10:${String(id % 60).padStart(2, "0")}:00Z`, ...more });

test("counts by state, the first ticket's title and the newest change, per queue and Bridge", async () => {
  const a = await newBridge("qv-a", "A");
  await say(a);
  await push(a, [
    tqueue("q_one", "white-snow"), tqueue("q_two", "red-fox"), tqueue("q_empty", "idle-pond"),
    t(1, "done", { title: "First of one", created_at: "2026-12-10T08:00:00Z", updated_at: "2026-12-16T09:00:00Z" }),
    t(2, "done", { queue: "q_one" }), t(3, "running", { queue: "q_one", updated_at: "2026-12-16T09:55:00Z" }), t(4, "held", { queue: "q_one" }), t(5, "cancelled", { queue: "q_one" }),
    t(6, "ready", { queue: "q_two", title: "Only of two" }),
  ].map((r) => (r.kind === "ticket" && r.key === "1" ? { ...r, data: { ...r.data, queue: "q_one" } } : r)));
  const w = workspace("qv-a", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const refs = ["q_one", "q_two", "q_empty"].map((id) => ({ bridgeId: a.bridgeId, id }));
  const s = await queueStats(w, refs);
  const one = s.get(`${a.bridgeId}/q_one`)!;
  assert.deepEqual(one.byState, { done: 2, running: 1, held: 1, cancelled: 1 });
  assert.equal(one.about, "First of one", "the title of the oldest ticket");
  assert.equal(one.lastChange?.toISOString(), "2026-12-16T09:55:00.000Z");
  assert.equal(s.get(`${a.bridgeId}/q_two`)!.about, "Only of two");
  assert.deepEqual(s.get(`${a.bridgeId}/q_empty`), { byState: {}, lastChange: null, about: null }, "a queue with no ticket has an entry with nothing in it");
  assert.equal((await queueStats(w, [])).size, 0);
});

test("a ticket of another workspace or another Bridge is never counted, even with my queue id", async () => {
  const mine = await newBridge("qv-m", "Mine");
  const theirs = await newBridge("qv-t", "Theirs");
  for (const o of [mine, theirs]) {
    await say(o);
    await push(o, [tqueue("q_same", "same"), t(1, "ready", { queue: "q_same", title: o === mine ? "mine" : "theirs" }), t(2, "blocked", { queue: "q_same" })]);
  }
  const w = workspace("qv-m", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const s = await queueStats(w, [{ bridgeId: mine.bridgeId, id: "q_same" }, { bridgeId: theirs.bridgeId, id: "q_same" }]);
  assert.deepEqual(s.get(`${mine.bridgeId}/q_same`)!.byState, { ready: 1, blocked: 1 });
  assert.equal(s.get(`${mine.bridgeId}/q_same`)!.about, "mine");
  assert.deepEqual(s.get(`${theirs.bridgeId}/q_same`)!.byState, {}, "their Bridge's tickets do not show");
  assert.equal(s.get(`${theirs.bridgeId}/q_same`)!.about, null);
  const ref = { bridgeId: theirs.bridgeId, id: "q_same" };
  assert.equal((await queueTickets(w, ref, { states: null, known: KNOWN, size: 25 })).total, 0);
  assert.deepEqual(await queueGroups(w, ref), []);
  assert.deepEqual(await needsYou(w, ref), []);
  assert.deepEqual(await openTickets(w, ref), []);
  assert.equal((await doneAmong(w, theirs.bridgeId, [1, 2])).size, 0);
});

test("every ticket of a queue, by group (no group last), needs you first, one page at a time", async () => {
  const o = await newBridge("qv-g", "G");
  await say(o);
  const recs = [tqueue("q_big", "big")];
  // 3 groups: "Export" (4), "Web" (3), none (2); plus a cancelled one in "Web"
  const spec: [number, string, string | null][] = [
    [1, "done", "Export"], [2, "blocked", "Export"], [3, "running", "Export"], [4, "ready", "Export"],
    [5, "done", "Web"], [6, "in_review", "Web"], [7, "held", "Web"], [8, "cancelled", "Web"],
    [9, "ready", null], [10, "mystery", null],
  ];
  for (const [id, state, group] of spec) recs.push(t(id, state, { queue: "q_big", ...(group ? { group } : {}), updated_at: `2026-12-16T09:${String(10 + id).padStart(2, "0")}:00Z` }) as never);
  await push(o, recs);
  const w = workspace("qv-g", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const ref = { bridgeId: o.bridgeId, id: "q_big" };
  const all = await queueTickets(w, ref, { states: null, known: KNOWN, size: 25 });
  assert.equal(all.total, 10, "every ticket, cancelled too");
  assert.deepEqual(all.rows.map((r) => r.id), [2, 3, 4, 1, 7, 6, 5, 8, 9, 10].map((x) => x), "by group, then blocked, held, running, review, ready, other, done, cancelled");
  assert.equal((await queueTickets(w, ref, { states: null, known: KNOWN, size: 10, page: "99" })).page, 1, "a page past the end is the last page");
  // the state filters
  assert.deepEqual((await queueTickets(w, ref, { states: ["blocked", "held"], known: KNOWN, size: 25 })).rows.map((r) => r.id), [2, 7]);
  assert.deepEqual((await queueTickets(w, ref, { states: [], known: KNOWN, size: 25 })).rows.map((r) => r.id), [10], "other: a state no chip names");
  assert.equal((await queueTickets(w, ref, { states: ["cancelled"], known: KNOWN, size: 25 })).total, 1);
  // groups: counted without the cancelled ticket; the no-group set last
  assert.deepEqual(await queueGroups(w, ref), [{ group: "Export", total: 4, done: 1 }, { group: "Web", total: 3, done: 1 }, { group: null, total: 2, done: 0 }]);
  // the banner and the panel
  assert.deepEqual((await needsYou(w, ref)).map((x) => [x.id, x.state]), [[2, "blocked"], [7, "held"]], "stopped first");
  assert.deepEqual((await needsYou(w, ref, 1)).map((x) => x.id), [2]);
  const open = (await openTickets(w, ref)).map((x) => x.state);
  assert.ok(open.every((s) => !["done", "cancelled"].includes(s)) && open.length === 7);
  assert.equal((await openTickets(w, ref, 3)).length, 3, "bounded");
  assert.deepEqual([...(await doneAmong(w, o.bridgeId, [1, 2, 5, 5]))].sort(), [1, 5]);
});

test("the machine of a handed-out ticket comes from its active run", async () => {
  const o = await newBridge("qv-r", "R");
  await say(o);
  await push(o, [tqueue("q_run", "run"), t(1, "running", { queue: "q_run" }), t(2, "running", { queue: "q_run" }), rec("run", "tickets:1:r1", { job_key: "tickets:1:r1", ticket_id: 1, state: "running", host: "worker-1", project: "web", started_at: "2026-12-16T09:30:00Z" })]);
  const w = workspace("qv-r", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const r = await queueTickets(w, { bridgeId: o.bridgeId, id: "q_run" }, { states: ["running", "claimed"], known: KNOWN, size: 25 });
  const byId = Object.fromEntries(r.rows.map((x) => [x.id, x.machine]));
  assert.equal(byId[2], null, "no run on a machine yet: no machine");
  assert.equal(byId[1], "worker-1");
});

test("a queue of hundreds of tickets is read one bounded page at a time, every ticket on exactly one page", async () => {
  const o = await newBridge("qv-h", "H");
  await say(o);
  const recs = [tqueue("q_many", "many")];
  for (let id = 1; id <= 230; id++) recs.push(t(id, id % 3 === 0 ? "done" : id % 3 === 1 ? "ready" : "in_review", { queue: "q_many", ...(id % 5 === 0 ? { group: `G${id % 4}` } : {}) }) as never);
  await push(o, recs);
  const w = workspace("qv-h", app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
  const ref = { bridgeId: o.bridgeId, id: "q_many" };
  const seen: number[] = [];
  for (let page = 1; page <= 5; page++) {
    const r = await queueTickets(w, ref, { states: null, known: KNOWN, size: 50, page: String(page) });
    assert.ok(r.rows.length <= 50, "a page is never longer than its size");
    assert.equal(r.total, 230);
    assert.equal(r.pages, 5);
    seen.push(...r.rows.map((x) => x.id));
  }
  assert.equal(new Set(seen).size, 230);
  assert.equal(seen.length, 230);
  const s = await queueStats(w, [ref]);
  assert.equal(s.get(`${o.bridgeId}/q_many`)!.byState.done, 76);
  // a size outside 10 | 25 | 50 is the caller's to check (src/db/needs-window.ts); a page number that is not a number is page 1
  assert.equal((await queueTickets(w, ref, { states: null, known: KNOWN, size: 10, page: "x" })).page, 1);
});
