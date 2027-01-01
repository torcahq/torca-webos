/**
 * Ticket source, group and release against a real Postgres: `TEST_DATABASE_URL` (a throwaway database; its public
 * schema is dropped and rebuilt). Ingest goes through handle() with the pool of the role torca_ingest; reads go
 * through the same functions the screens and the API use (src/db/sets.ts) with the pool of the role torca_app.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { desc, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { setJson } from "../../src/api-schema/set-json.ts";
import { GroupList } from "../../src/api-schema/v1.ts";
import { filterValues, setRows, sharedSetKeys, ticketConditions } from "../../src/db/sets.ts";
import { workspace } from "../../src/db/workspace.ts";
import { handle } from "../../src/ingest/handle.ts";
import type { Call } from "../../src/ingest/protocol.ts";
import { createToken } from "../../src/server/tokens.ts";

const { bridges, tickets, workspaces, DEFAULT_WORKSPACE_ID } = schema;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database; see PR_DESCRIPTION.md)");
process.env.TOKEN_HMAC_KEY ??= "torca_hk_" + "k".repeat(43);

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;

const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));
const NOW = new Date("2026-12-16T10:00:05Z");
const AS_OF = "2026-12-16T10:00:00Z";

async function call(c: Call, token: string, body: unknown) {
  const req = new Request(`http://localhost/connect/v1/${c}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handle(c, req, { db: ingest, now: () => NOW, log: () => {} });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

let n = 0;
/** A Bridge of the default workspace that has said hello. */
async function newBridge(name: string) {
  const [b] = await app.insert(bridges).values({ orgId: DEFAULT_WORKSPACE_ID, name }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.id, now: new Date(NOW.getTime() - 60_000) });
  const epoch = `epoch-${++n}`;
  const instance_id = `ci-${n}`;
  const h = await call("hello", t.token, { ...golden("hello"), epoch, instance_id });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { bridgeId: b.id, token: t.token, epoch, instance_id };
}

/** One sync of ticket records (everything else of the golden call removed). */
async function sendTickets(b: Awaited<ReturnType<typeof newBridge>>, data: Record<string, unknown>[], rev = "r1") {
  const records = data.map((d) => ({ kind: "ticket", key: String(d.id), rev: `${rev}-${d.id}`, as_of: AS_OF, data: { project: "web", state: "ready", ...d } }));
  const s = await call("sync", b.token, { ...golden("sync"), epoch: b.epoch, instance_id: b.instance_id, records, removed: [], events: [], results: [] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return s.body;
}

const row = async (bridgeId: string, id: number) => (await owner.execute(sql`select * from tickets where bridge_id = ${bridgeId} and id = ${id}`)).rows[0] as Record<string, any>;
const ws = () => workspace(DEFAULT_WORKSPACE_ID, app);

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

/* ---------- ingest ---------- */

test("a ticket with the new fields is stored with them; one without them looks as before", async () => {
  const b = await newBridge("Ingest");
  await sendTickets(b, [
    {
      id: 1, source_system: "tracker", source_type: "task", source_id: "10412", source_key: "APP-12.1", source_parent: "APP-12",
      source_url: "https://tracker.example.com/browse/APP-12.1", source_rev: "7", group: "APP-12", release: "2.0",
    },
    { id: 2 }, // an older Bridge sends none of them
    { id: 3, source_system: "tracker", source_type: "story", group: "APP-12", release: "2.0" }, // a Bridge that does not share tickets
  ]);
  const one = await row(b.bridgeId, 1);
  assert.deepEqual(
    [one.source_system, one.source_type, one.source_id, one.source_key, one.source_parent, one.source_url, one.source_rev, one.grp, one.release],
    ["tracker", "task", "10412", "APP-12.1", "APP-12", "https://tracker.example.com/browse/APP-12.1", "7", "APP-12", "2.0"],
  );
  const old = await row(b.bridgeId, 2);
  assert.deepEqual([old.source_system, old.source_type, old.source_id, old.source_key, old.source_parent, old.source_url, old.source_rev, old.grp, old.release], Array(9).fill(null));
  assert.equal(old.state, "ready");
  const lean = await row(b.bridgeId, 3);
  assert.deepEqual([lean.source_system, lean.source_type, lean.source_key, lean.source_url, lean.grp, lean.release], ["tracker", "story", null, null, "APP-12", "2.0"]);
  // the app role reads the new columns (table-level grants)
  const [viaApp] = await ws().db.select().from(tickets).where(ws().of(tickets, sql`${tickets.id} = 1`));
  assert.equal(viaApp.group, "APP-12");
  assert.equal(viaApp.sourceKey, "APP-12.1");
});

test("a source_url that is not a plain web link is dropped, the rest of the ticket stays", async () => {
  const b = await newBridge("Urls");
  const urls: [number, unknown, string | null][] = [
    [10, "javascript:alert(1)", null],
    [11, "JAVASCRIPT:alert(1)", null],
    [12, "data:text/html,<b>x</b>", null],
    [13, "ftp://tracker.example.com/x", null],
    [14, "https://user:secret@tracker.example.com/x", null],
    [15, "https://user@tracker.example.com/x", null],
    [16, "not a url", null],
    [17, "/relative/path", null],
    [18, "", null],
    [19, "http://tracker.example.com/x", "http://tracker.example.com/x"],
    [20, "HTTPS://tracker.example.com/x?a=1#f", "HTTPS://tracker.example.com/x?a=1#f"],
  ];
  await sendTickets(b, urls.map(([id, url]) => ({ id, source_url: url, source_key: `K-${id}`, group: "U" })));
  for (const [id, , want] of urls) {
    const r = await row(b.bridgeId, id);
    assert.equal(r.source_url, want, `ticket ${id}`);
    assert.equal(r.source_key, `K-${id}`);
    assert.equal(r.grp, "U");
  }
});

test("empty strings are stored as null; a record is only rewritten when its rev changes", async () => {
  const b = await newBridge("Revs");
  await sendTickets(b, [{ id: 1, group: "", release: "  ", source_key: "A-1" }], "a");
  let r = await row(b.bridgeId, 1);
  assert.deepEqual([r.grp, r.release, r.source_key], [null, null, "A-1"]);
  // same rev, data changed: skipped, as for every field
  await call("sync", b.token, {
    ...golden("sync"), epoch: b.epoch, instance_id: b.instance_id, removed: [], events: [], results: [],
    records: [{ kind: "ticket", key: "1", rev: "a-1", as_of: AS_OF, data: { id: 1, project: "web", state: "ready", group: "G" } }],
  });
  r = await row(b.bridgeId, 1);
  assert.equal(r.grp, null);
  // new rev: the fields arrive on the row stored before
  await sendTickets(b, [{ id: 1, group: "G", release: "1.0", source_key: "A-1" }], "b");
  r = await row(b.bridgeId, 1);
  assert.deepEqual([r.grp, r.release], ["G", "1.0"]);
});

/* ---------- counts ---------- */

test("counts: m is not cancelled, n is done, cancelled apart, cost over all; more than 300 tickets", async () => {
  const b = await newBridge("Counts");
  const base = (id: number, state: string, o: Partial<typeof tickets.$inferInsert> = {}): typeof tickets.$inferInsert => ({
    orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.bridgeId, id, state, title: `t${id}`, project: "web", group: "BIG", createdAt: NOW, updatedAt: new Date(NOW.getTime() + id), seenAt: NOW, ...o,
  });
  const rows: (typeof tickets.$inferInsert)[] = [];
  let id = 1;
  for (let i = 0; i < 200; i++) rows.push(base(id++, "done", { costUsd: 0.1, prUrl: "https://git.example.com/pr/1" })); // merged: not an open PR
  for (let i = 0; i < 100; i++) rows.push(base(id++, "ready", { prUrl: i < 10 ? "https://git.example.com/pr/2" : null })); // 10 open PRs, no cost
  for (let i = 0; i < 20; i++) rows.push(base(id++, "cancelled", { costUsd: 1, prUrl: "https://git.example.com/pr/3" })); // cost counts, PR does not
  // a group whose tickets have no cost, and one with nothing but cancelled tickets
  rows.push(base(id++, "done", { group: "NOCOST" }), base(id++, "ready", { group: "NOCOST" }));
  rows.push(base(id++, "cancelled", { group: "GONE", costUsd: 2.5 }), base(id++, "cancelled", { group: "GONE" }));
  await owner.insert(tickets).values(rows);

  const { rows: sets } = await setRows(ws(), { kind: "group", key: "BIG", bridge: b.bridgeId });
  assert.equal(sets.length, 1);
  const s = sets[0];
  assert.deepEqual([s.tickets, s.done, s.cancelled], [300, 200, 20]);
  assert.deepEqual(s.byState, { done: 200, ready: 100, cancelled: 20 });
  assert.ok(Math.abs((s.costUsd ?? 0) - (200 * 0.1 + 20 * 1)) < 1e-6, `cost ${s.costUsd}`);
  assert.equal(s.ticketsWithCost, 220);
  assert.equal(s.openPrs, 10);
  assert.deepEqual(s.projects, ["web"]);
  // the ticket list stops at 300 rows; the counts do not
  const list = await ws().db.select().from(tickets).where(ws().of(tickets, ...ticketConditions({ group: "BIG", bridge: b.bridgeId }))).orderBy(desc(tickets.updatedAt)).limit(300);
  assert.equal(list.length, 300);
  assert.equal(s.tickets + s.cancelled, 320);

  const all = (await setRows(ws(), { kind: "group", bridge: b.bridgeId })).rows;
  const by = Object.fromEntries(all.map((r) => [r.key, r]));
  assert.equal(by.NOCOST.costUsd, null, "no ticket has a cost: null, not 0");
  assert.equal(by.NOCOST.ticketsWithCost, 0);
  assert.deepEqual([by.NOCOST.tickets, by.NOCOST.done], [2, 1]);
  assert.deepEqual([by.GONE.tickets, by.GONE.done, by.GONE.cancelled], [0, 0, 2]);
  assert.equal(by.GONE.costUsd, 2.5);
});

test("a set that spans projects: a project filter counts only that project", async () => {
  const b = await newBridge("Projects");
  const t = (id: number, state: string, project: string, costUsd: number | null) => ({
    orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.bridgeId, id, state, title: `t${id}`, project, release: "3.0", costUsd, createdAt: NOW, updatedAt: NOW, seenAt: NOW,
  });
  await owner.insert(tickets).values([t(1, "done", "web", 1), t(2, "ready", "web", null), t(3, "done", "api", 2), t(4, "done", "api", 4), t(5, "cancelled", "api", 8)]);
  const whole = (await setRows(ws(), { kind: "release", key: "3.0" })).rows[0];
  assert.deepEqual([whole.tickets, whole.done, whole.cancelled, whole.costUsd, whole.projects], [4, 3, 1, 15, ["api", "web"]]);
  const web = (await setRows(ws(), { kind: "release", key: "3.0", project: "web" })).rows[0];
  assert.deepEqual([web.tickets, web.done, web.cancelled, web.costUsd, web.projects], [2, 1, 0, 1, ["web"]]);
  const api = (await setRows(ws(), { kind: "release", key: "3.0", project: "api" })).rows[0];
  assert.deepEqual([api.tickets, api.done, api.cancelled, api.costUsd], [2, 2, 1, 14]);
  assert.equal((await setRows(ws(), { kind: "release", key: "3.0", project: "nowhere" })).rows.length, 0);
});

test("two Bridges of one workspace never mix, and another workspace is never seen", async () => {
  const a = await newBridge("Mix A");
  const c = await newBridge("Mix B");
  // the same key and the same ticket ids on both Bridges
  await sendTickets(a, [{ id: 1, state: "done", group: "SHARED", cost_usd: 1 }, { id: 2, state: "done", group: "SHARED", cost_usd: 2 }, { id: 3, state: "ready", group: "ONLY-A" }]);
  await sendTickets(c, [{ id: 1, state: "ready", group: "SHARED", cost_usd: 10 }, { id: 2, state: "ready", group: "SHARED" }, { id: 3, state: "cancelled", group: "SHARED", cost_usd: 5 }]);
  await owner.insert(workspaces).values({ id: "other", name: "Other" });
  const [ob] = await owner.insert(bridges).values({ orgId: "other", name: "Foreign" }).returning({ id: bridges.id });
  await owner.insert(tickets).values({ orgId: "other", bridgeId: ob.id, id: 1, state: "done", title: "x", project: "web", group: "SHARED", costUsd: 99, createdAt: NOW, updatedAt: NOW, seenAt: NOW });

  const { rows } = await setRows(ws(), { kind: "group", key: "SHARED" });
  assert.equal(rows.length, 2, "one row per Bridge");
  const ra = rows.find((r) => r.bridgeId === a.bridgeId)!;
  const rc = rows.find((r) => r.bridgeId === c.bridgeId)!;
  assert.deepEqual([ra.bridgeName, ra.tickets, ra.done, ra.cancelled, ra.costUsd], ["Mix A", 2, 2, 0, 3]);
  assert.deepEqual([rc.bridgeName, rc.tickets, rc.done, rc.cancelled, rc.costUsd], ["Mix B", 2, 0, 1, 15]);
  assert.deepEqual((await setRows(ws(), { kind: "group", key: "SHARED", bridge: c.bridgeId })).rows.map((r) => r.bridgeName), ["Mix B"]);
  const shared = await sharedSetKeys(ws(), "group", ["SHARED", "ONLY-A", "NOPE"]);
  assert.deepEqual([...shared], ["SHARED"], "only a key on two Bridges of this workspace needs the Bridge in its link");
  // the foreign workspace has its own view
  const foreign = (await setRows(workspace("other", app), { kind: "group", key: "SHARED" })).rows;
  assert.deepEqual(foreign.map((r) => [r.bridgeName, r.costUsd]), [["Foreign", 99]]);
  // the rows fit the v1 contract as the endpoint sends them
  const body = { as_of: null, project: null, kind: "group", key: "SHARED", bridge: null, groups: rows.map(setJson), limit: 100, more: false };
  assert.equal(GroupList.safeParse(body).success, true, JSON.stringify(GroupList.safeParse(body).error?.issues));
  // the ticket list filtered by the key and a Bridge holds that Bridge's tickets only
  const list = await ws().db.select().from(tickets).where(ws().of(tickets, ...ticketConditions({ group: "SHARED", bridge: a.bridgeId })));
  assert.deepEqual(list.map((t) => t.bridgeId), [a.bridgeId, a.bridgeId]);
});

/* ---------- filters ---------- */

test("filters narrow by source system, type, group and release; their values come from what is present", async () => {
  const b = await newBridge("Filters");
  await sendTickets(b, [
    { id: 1, project: "fp", source_system: "acme", source_type: "task", group: "S-1", release: "1.0" },
    { id: 2, project: "fp", source_system: "acme", source_type: "bug", group: "S-1" },
    { id: 3, project: "fp", source_system: "other", source_type: "task", release: "1.0" },
    { id: 4, project: "fp" },
    { id: 5, project: "elsewhere", source_system: "third", group: "Z" },
  ]);
  const ids = async (f: Parameters<typeof ticketConditions>[0]) =>
    (await ws().db.select({ id: tickets.id }).from(tickets).where(ws().of(tickets, sql`${tickets.bridgeId} = ${b.bridgeId}`, ...ticketConditions(f))).orderBy(tickets.id)).map((r) => r.id);
  assert.deepEqual(await ids({ source: "acme" }), [1, 2]);
  assert.deepEqual(await ids({ sourceType: "task" }), [1, 3]);
  assert.deepEqual(await ids({ group: "S-1" }), [1, 2]);
  assert.deepEqual(await ids({ release: "1.0" }), [1, 3]);
  assert.deepEqual(await ids({ source: "acme", sourceType: "task", release: "1.0" }), [1]);
  assert.deepEqual(await ids({ source: "acme", sourceType: "nothing" }), []);
  assert.deepEqual(await ids({}), [1, 2, 3, 4, 5]);

  // the top bar's queue filter: a name stands for one queue per Bridge; no queue matches nothing, never everything
  await sendTickets(b, [{ id: 6, project: "fp", queue: "q_fast" }, { id: 7, project: "fp", queue: "q_slow" }, { id: 8, project: "fp", queue: "q_fast" }], "r2");
  assert.deepEqual(await ids({ queues: [{ bridgeId: b.bridgeId, id: "q_fast" }] }), [6, 8]);
  assert.deepEqual(await ids({ queues: [{ bridgeId: b.bridgeId, id: "q_fast" }, { bridgeId: b.bridgeId, id: "q_slow" }] }), [6, 7, 8]);
  assert.deepEqual(await ids({ queues: [{ bridgeId: "00000000-0000-4000-8000-00000000dead", id: "q_fast" }] }), []);
  assert.deepEqual(await ids({ queues: [] }), []);

  const inProject = await filterValues(ws(), "fp");
  assert.deepEqual(inProject, { source: ["acme", "other"], sourceType: ["bug", "task"], sourceMore: false, group: true, release: true });
  // groups and releases are searched on demand, not listed
  assert.deepEqual((await setRows(ws(), { kind: "group", project: "fp", bridge: b.bridgeId, limit: 20 })).rows.map((r) => r.key), ["S-1"]);
  assert.deepEqual((await setRows(ws(), { kind: "group", q: "z", bridge: b.bridgeId, limit: 20 })).rows.map((r) => r.key), ["Z"]);
  const none = await filterValues(ws(), "no such project");
  assert.deepEqual(none, { source: [], sourceType: [], sourceMore: false, group: false, release: false }, "a filter without values is hidden by the screen");
});
