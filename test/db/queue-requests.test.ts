/**
 * Queue requests against a real Postgres (`TEST_DATABASE_URL`, a throwaway database; its public schema is dropped and
 * rebuilt). The app asks with the pool of the role torca_app (src/server/requests.ts); the Bridge's calls go through
 * handle() with the pool of torca_ingest. What each role cannot do is tested on the table itself.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { handle } from "../../src/ingest/handle.ts";
import type { Call } from "../../src/ingest/protocol.ts";
import type { Who } from "../../src/server/bridges.ts";
import { findQueue, pendingQueues, queueProjects, renamedTo } from "../../src/db/queues.ts";
import { workspace } from "../../src/db/workspace.ts";
import { askRequest, QUEUE_CHANGED, QUEUE_NAMES, requestOptions, requestViews, RequestRefused, undoRequest } from "../../src/server/requests.ts";
import { signerFromSeed, type Signer } from "../../src/server/signing.ts";
import { createToken } from "../../src/server/tokens.ts";

const { bridges, requests, workspaces } = schema;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
process.env.TOKEN_HMAC_KEY ??= "torca_hk_" + "k".repeat(43);
const SEED = "torca-cloud-test-key-NOT-SECRET!";
const KEY = "torca_sk_" + Buffer.from(SEED).toString("base64url");
process.env.REQUEST_SIGNING_KEY = KEY;
const signer = signerFromSeed(Buffer.from(SEED));

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;

const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));
const clock = new Date("2026-12-16T10:00:00Z");
const at = (s: number) => new Date(clock.getTime() + s * 1000);
const logged: string[] = [];

async function call(c: Call, token: string, body: unknown, now = clock) {
  const req = new Request(`http://localhost/connect/v1/${c}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handle(c, req, { db: ingest, now: () => now, log: (l) => logged.push(JSON.stringify(l)) });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Record<string, any> };
}

const DIGEST = "3f".repeat(32);
let n = 0;
type B = { org: string; bridgeId: string; token: string; epoch: string; instance_id: string };
async function newBridge(org: string, policy: Record<string, unknown> = golden("hello").policy): Promise<B> {
  await owner.insert(workspaces).values({ id: org, name: org }).onConflictDoNothing();
  const [b] = await app.insert(bridges).values({ orgId: org, name: `b${++n}` }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: org, bridgeId: b.id, now: new Date(clock.getTime() - 60_000) });
  const epoch = `epoch-${n}`;
  const instance_id = `ci-${n}`;
  const h = await call("hello", t.token, { ...golden("hello"), epoch, instance_id, policy });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual(h.body.keys.map((k: any) => k.public_key), [signer.publicKey], "hello_answer.keys names the public key");
  const bb = { org, bridgeId: b.id, token: t.token, epoch, instance_id };
  await sync(bb, [], [
    { kind: "host", key: "worker-1", rev: `h${n}`, as_of: clock.toISOString(), data: { ...golden("sync").records.find((r: any) => r.kind === "host").data } },
    ticket(42, "held"),
    ticket(43, "ready"),
    text(42),
    text(43),
  ]);
  return bb;
}
const ticket = (id: number, state: string, digest = DIGEST, updated = "2026-12-16T09:55:00.123456Z") => ({
  kind: "ticket", key: String(id), rev: `t${id}-${state}-${digest.slice(0, 4)}-${updated}`, as_of: "2026-12-16T09:59:00Z",
  data: { id, project: "web", state, priority: 50, title: `T${id}`, digest, created_at: "2026-12-16T08:00:00Z", updated_at: updated },
});
const text = (id: number, digest = DIGEST, rev = "1") => ({ kind: "ticket_text", key: String(id), rev: `x${id}-${rev}-${digest.slice(0, 4)}`, as_of: "2026-12-16T09:59:00Z", data: { ticket_id: id, digest, body: `Body of ${id}` } });
async function sync(b: B, results: unknown[] = [], records: unknown[] = [], now = clock) {
  const s = await call("sync", b.token, { ...golden("sync"), epoch: b.epoch, instance_id: b.instance_id, records, removed: [], events: [], results }, now);
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return s;
}
const who = (org: string, role: Who["role"] = "member", userId = "user_member1"): Who => ({ userId, workspaceId: org, role });
const refused = async (p: Promise<unknown>, why: string) => {
  await assert.rejects(p, (e: unknown) => e instanceof RequestRefused && e.why === why, why);
};
const rowCount = async () => Number((await owner.execute<{ n: number }>(sql`select count(*)::int as n from requests`)).rows[0].n);

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});
after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

/* ---------- queues ---------- */

const tq = (id: string, name: string, more: Record<string, unknown> = {}) => ({
  kind: "tqueue", key: id, rev: `q-${id}-${JSON.stringify(more)}`, as_of: clock.toISOString(),
  data: { id, name, priority: "normal", weight: 1, share_pct: 50, projects: [], running: 0, ready: 0, held: 0, default: false, ...more },
});
const T0 = "2026-12-16T09:00:00.123456Z";
const DEF = tq("q_def", "default", { default: true, projects: ["web"] });
const NIGHT = tq("q_night", "nightly", { priority: "low", projects: ["api"], changed_at: T0 });
const admin = (org: string, userId = "user_admin1") => who(org, "admin", userId);
const send = (b: B, w: Who, name: string, args: unknown, shown?: unknown, now = clock) => askRequest(app, w, b.org, { bridgeId: b.bridgeId, name, args, shown }, now, { signer });
/** the request goes out, then the Bridge answers */
async function answer(b: B, id: string, result: Record<string, unknown>, refusal: Record<string, unknown> | null = null) {
  await sync(b, [], [], at(6));
  await sync(b, [{ id, state: refusal ? "refused" : "done", refusal, result, finished_at: at(9).toISOString() }], [], at(10));
}
const ARGS: Record<string, unknown> = {
  "queue.add": { name: "fast", priority: "high", weight: 1, max_running: null, projects: [] },
  "queue.set": { queue: "q_night", weight: 2 },
  "queue.rename": { queue: "q_night", name: "overnight" },
  "queue.delete": { queue: "q_night" },
  "queue.restore": { queue: "q_night" },
  "queue.assign": { queue: "q_night", projects: ["web"], ticket_ids: [43] },
  "queue.pause": { queue: "q_night", until: null },
  "queue.resume": { queue: "q_night" },
};

test("a member who calls every queue request directly is refused, and nothing is signed", async () => {
  const b = await newBridge("qm");
  await sync(b, [], [DEF, NIGHT]);
  let signed = 0;
  const spy: Signer = { ...signer, sign: (body) => (signed++, signer.sign(body)) };
  const before = await rowCount();
  for (const name of QUEUE_NAMES)
    await refused(askRequest(app, who("qm"), "qm", { bridgeId: b.bridgeId, name, args: ARGS[name], shown: { changed_at: T0 } }, clock, { signer: spy }), "not-admin");
  assert.equal(signed, 0, "nothing signed");
  assert.equal(await rowCount(), before, "nothing stored");
  const o = await requestOptions(app, who("qm"), "qm", b.bridgeId, process.env);
  assert.ok(QUEUE_NAMES.every((n) => o.takes.includes(n) && !o.may.includes(n)), "a member is never offered the buttons");
  const oa = await requestOptions(app, admin("qm"), "qm", b.bridgeId, process.env);
  assert.ok(QUEUE_NAMES.every((n) => oa.may.includes(n)));
});

test("an admin's change carries the queue's time as shown; a queue that changed meanwhile is refused", async () => {
  const b = await newBridge("qa");
  await sync(b, [], [DEF, NIGHT, tq("q_gone", "old", { deleted_at: "2026-12-15T10:00:00Z", changed_at: T0 })]);
  const before = await rowCount();
  await refused(send(b, admin("qa"), "queue.set", { queue: "q_night", weight: 2 }), "bad-args"); // nothing shown
  await assert.rejects(send(b, admin("qa"), "queue.set", { queue: "q_night", weight: 2 }, { changed_at: "2026-12-16T08:00:00Z" }), (e: unknown) => e instanceof RequestRefused && e.why === "changed" && e.message === QUEUE_CHANGED);
  await refused(send(b, admin("qa"), "queue.set", { queue: "q_nope", weight: 2 }, { changed_at: null }), "not-found");
  await refused(send(b, admin("qa"), "queue.set", { queue: "nightly", weight: 2 }, { changed_at: T0 }), "bad-args"); // by id only
  await refused(send(b, admin("qa"), "queue.restore", { queue: "q_night" }, { changed_at: T0 }), "changed"); // not deleted
  await refused(send(b, admin("qa"), "queue.pause", { queue: "q_gone", until: null }, { changed_at: T0 }), "changed"); // deleted
  await refused(send(b, admin("qa"), "queue.assign", { queue: "q_night", ticket_ids: [999] }, { changed_at: T0 }), "not-found");
  assert.equal(await rowCount(), before);
  for (const name of QUEUE_NAMES) {
    const args = name === "queue.restore" ? { queue: "q_gone" } : ARGS[name];
    const r = await send(b, admin("qa"), name, args, { changed_at: T0 });
    const [row] = await owner.select().from(requests).where(sql`id = ${r.id}`);
    assert.deepEqual(row.args, name === "queue.assign" ? { queue: "q_night", projects: ["web"], ticket_ids: [43] } : args, name);
    assert.equal(row.expect.changed_at, name === "queue.add" ? null : T0, `${name}: the Bridge's own text of the time`);
    assert.equal(JSON.parse(row.signed).scope, "tickets");
    await undoRequest(app, admin("qa"), "qa", r.id, at(1), { signer }); // never sent
  }
  // left out against null: most running
  const r1 = await send(b, admin("qa"), "queue.set", { queue: "q_night", max_running: null }, { changed_at: T0 });
  const r2 = await send(b, admin("qa"), "queue.set", { queue: "q_night", weight: 3 }, { changed_at: T0 });
  const args = async (id: string) => JSON.parse((await owner.select().from(requests).where(sql`id = ${id}`))[0].signed).args;
  assert.deepEqual(await args(r1.id), { queue: "q_night", max_running: null });
  assert.deepEqual(await args(r2.id), { queue: "q_night", weight: 3 });
});

test("a refused name shows the Bridge's own sentence", async () => {
  const b = await newBridge("qr");
  await sync(b, [], [DEF]);
  const r = await send(b, admin("qr"), "queue.add", { name: "fast-lane", priority: "normal", weight: 1, max_running: null, projects: [] });
  const reason = "'fast-lane' is the old name of queue 'slow' until 2027-01-10";
  await answer(b, r.id, {}, { code: "changed", reason, retry_after_s: null, protocols: null });
  const [v] = await requestViews(app, admin("qr"), "qr", [r.id]);
  assert.equal(v.state, "refused");
  assert.equal(v.code, "changed");
  assert.equal(v.reason, reason);
  assert.deepEqual(await pendingQueues(workspace("qr", app as any), at(10)), [], "a refused queue is not waiting");
});

test("a rename while another page is open: the new address works at once, the old one leads there, the other page is refused", async () => {
  const b = await newBridge("qn");
  await sync(b, [], [DEF, NIGHT]);
  const ws = workspace("qn", app as any);
  const r = await send(b, admin("qn"), "queue.rename", { queue: "q_night", name: "overnight" }, { changed_at: T0 });
  const T1 = "2026-12-16T10:00:08.120000+00:00";
  await answer(b, r.id, { queue: "q_night", name: "overnight", changed: true, changed_at: T1, old_name: "nightly" });
  // the copy still has the old name: the new address finds the queue by the request
  assert.deepEqual(await renamedTo(ws, "overnight", at(20)), { bridgeId: b.bridgeId, id: "q_night" });
  // the one who renamed may go on from the Bridge's answer; someone else with the same time may not
  const own = await send(b, admin("qn"), "queue.set", { queue: "q_night", weight: 2 }, { changed_at: T1 }, at(20));
  assert.equal((await owner.select().from(requests).where(sql`id = ${own.id}`))[0].expect.changed_at, T1);
  await refused(send(b, admin("qn", "user_admin2"), "queue.set", { queue: "q_night", weight: 2 }, { changed_at: T1 }, at(20)), "changed");
  // the copy arrives: the other page, still showing the old time, is refused
  await sync(b, [], [tq("q_night", "overnight", { priority: "low", projects: ["api"], changed_at: "2026-12-16T10:00:08.12Z", old_names: { nightly: "2027-01-15T10:00:00Z" } })], at(30));
  await assert.rejects(send(b, admin("qn", "user_admin2"), "queue.pause", { queue: "q_night", until: null }, { changed_at: T0 }, at(30)), (e: unknown) => e instanceof RequestRefused && e.message === QUEUE_CHANGED);
  const old = await findQueue(ws, "nightly", at(30));
  assert.equal(old?.page, "overnight");
  assert.equal(old?.moved, true, "the old address leads to the new one");
});

test("Undo of a new queue: its projects back where they were, then the queue away; whole or not at all", async () => {
  const b = await newBridge("qu");
  await sync(b, [], [DEF]);
  const r = await send(b, admin("qu"), "queue.add", { name: null, priority: "high", weight: 1, max_running: null, projects: ["web"] });
  const ws = workspace("qu", app as any);
  assert.equal((await pendingQueues(ws, at(1))).length, 1, "waiting");
  const res = { queue: "q_7fk2mz", name: "brisk-otter", changed: true, changed_at: "2026-12-16T10:00:08.120000+00:00", projects: ["web"], old_projects: { web: "q_def" } };
  await answer(b, r.id, res);
  const [p] = await pendingQueues(ws, at(20));
  assert.equal(p?.requestId, r.id, "done, but not in the copy yet: still waiting");
  await refused(undoRequest(app, admin("qu"), "qu", r.id, at(20), { signer }), "not-yet");
  const left = await owner.select().from(requests).where(sql`undoes = ${r.id}`);
  assert.ok(left.every((x) => x.state === "undone"), "a refused step leaves no other step to be sent");
  await owner.delete(requests).where(sql`undoes = ${r.id}`);
  await sync(b, [], [tq("q_7fk2mz", "brisk-otter", { priority: "high", projects: ["web"], changed_at: res.changed_at })], at(25));
  assert.deepEqual(await pendingQueues(ws, at(26)), [], "in the copy: a queue like any other");
  const u = await undoRequest(app, admin("qu"), "qu", r.id, at(26), { signer });
  assert.equal(u.requests.length, 2);
  const rows = await owner.select().from(requests).where(sql`undoes = ${r.id}`);
  const by = Object.fromEntries(rows.map((x) => [x.name, x]));
  assert.deepEqual(by["queue.assign"].args, { queue: "q_def", projects: ["web"], ticket_ids: [] });
  assert.deepEqual(by["queue.delete"].args, { queue: "q_7fk2mz" });
  assert.equal(by["queue.delete"].expect.changed_at, res.changed_at, "the delete is guarded too");
  assert.ok(by["queue.assign"].id < by["queue.delete"].id, "sent in this order: projects first");
  // a member cannot undo an admin's queue request either (it is not theirs, and not theirs to ask)
  await refused(undoRequest(app, who("qu"), "qu", r.id, at(26), { signer }), "not-found");
});

test("Undo of a delete restores, guarded by the result's time", async () => {
  const b = await newBridge("qd");
  await sync(b, [], [DEF, NIGHT]);
  const r = await send(b, admin("qd"), "queue.delete", { queue: "q_night" }, { changed_at: T0 });
  const T1 = "2026-12-16T10:00:08.120000+00:00";
  await answer(b, r.id, { queue: "q_night", name: "nightly", changed: true, changed_at: T1, moved_projects: 1, moved_tickets: 0, moved_to: "q_def", restore_until: "2026-12-23T10:00:08Z" });
  await sync(b, [], [tq("q_night", "nightly", { priority: "low", projects: [], changed_at: T1, deleted_at: T1 })], at(12));
  const u = await undoRequest(app, admin("qd"), "qd", r.id, at(12), { signer });
  const [row] = await owner.select().from(requests).where(sql`id = ${u.requests[0]}`);
  assert.equal(row.name, "queue.restore");
  assert.equal(row.expect.changed_at, T1);
});

test("waiting queues, renames and projects are read only from the caller's workspace", async () => {
  const a = await newBridge("qx");
  const z = await newBridge("qy");
  await sync(a, [], [DEF, NIGHT]);
  await sync(z, [], [tq("q_def", "default", { default: true, projects: ["secret-z"] })]);
  await send(z, admin("qy"), "queue.add", { name: "theirs", priority: "normal", weight: 1, max_running: null, projects: [] });
  const rz = await send(z, admin("qy"), "queue.rename", { queue: "q_def", name: "zdefault" }, { changed_at: null });
  await answer(z, rz.id, { queue: "q_def", name: "zdefault", changed: true, changed_at: "2026-12-16T10:00:08Z", old_name: "default" });
  const wa = workspace("qx", app as any);
  assert.deepEqual(await pendingQueues(wa, at(1)), []);
  assert.equal(await renamedTo(wa, "zdefault", at(20)), null);
  const projects = await queueProjects(wa);
  assert.ok(projects.length > 0 && projects.every((p) => p.bridgeId === a.bridgeId), "only this workspace's Bridge");
  assert.ok(!projects.some((p) => p.project === "secret-z"));
  assert.deepEqual([...new Set(projects.map((p) => p.project))].sort(), ["api", "web"]);
  const wz = workspace("qy", app as any);
  assert.equal((await pendingQueues(wz, at(1)))[0]?.name, "theirs");
});

test("Undo of a pause, a resume, a move and a new queue is refused once someone else changed it", async () => {
  const b = await newBridge("qg");
  const w = admin("qg");
  const undo = (id: string, s: number) => undoRequest(app, w, "qg", id, at(s), { signer });
  const pause = (since: string, k: string, active = true) => ({ kind: "pause", key: "queue:q_night", rev: `p${k}`, as_of: clock.toISOString(), data: { scope: "queue:q_night", reason: "manual", since, until: null, set_by: "cli:ops", auto_resume: false, note: "", active } });
  const S1 = "2026-12-16T10:00:08Z";
  const night = (more: Record<string, unknown>) => tq("q_night", "nightly", { priority: "low", projects: ["api"], changed_at: T0, ...more });
  await sync(b, [], [DEF, night({})]);

  // pause: inside its 5 s only. Once set, torca may have merged someone else's pause into it without a trace
  const p0 = await send(b, w, "queue.pause", { queue: "q_night", until: null }, { changed_at: T0 });
  assert.equal((await undo(p0.id, 1)).undone, true);
  const p = await send(b, w, "queue.pause", { queue: "q_night", until: null }, { changed_at: T0 });
  await answer(b, p.id, { queue: "q_night", name: "nightly", paused: true, changed: true, since: S1, until: null });
  await sync(b, [], [night({ paused: true }), pause(S1, "1")], at(70));
  await refused(undo(p.id, 80), "nothing-to-undo");

  // resume: paused again by someone else
  const r = await send(b, w, "queue.resume", { queue: "q_night" }, { changed_at: T0 });
  await answer(b, r.id, { queue: "q_night", name: "nightly", paused: false, changed: true, until: null });
  await refused(undo(r.id, 90), "changed");
  await sync(b, [], [night({}), pause(S1, "0", false)], at(90));
  const [r1, r2] = await Promise.allSettled([undo(r.id, 91), undo(r.id, 91)]); // two clicks
  assert.deepEqual([r1.status, r2.status].sort(), ["fulfilled", "rejected"]);
  assert.equal((await owner.select().from(requests).where(sql`undoes = ${r.id}`)).length, 1, "one reverse request");

  // move: the project went on to a third queue
  const m = await send(b, w, "queue.assign", { queue: "q_night", projects: ["web"] }, { changed_at: T0 });
  await answer(b, m.id, { queue: "q_night", name: "nightly", changed: true, changed_at: T0, old_projects: { web: "q_def" }, old_tickets: {} });
  await sync(b, [], [night({ projects: ["api"], held: 1 }), tq("q_fast", "fast", { projects: ["web"] })], at(91));
  await refused(undo(m.id, 92), "changed");
  await sync(b, [], [night({ projects: ["api", "web"], held: 2 })], at(93));
  assert.equal((await undo(m.id, 94)).requests.length, 1);

  // a new queue that got another project since
  const n1 = await send(b, w, "queue.add", { name: "brisk", priority: "normal", weight: 1, max_running: null, projects: [] });
  await answer(b, n1.id, { queue: "q_new", name: "brisk", changed: true, changed_at: S1, projects: [], old_projects: {} });
  await sync(b, [], [tq("q_new", "brisk", { projects: ["docs"], changed_at: S1 })], at(95));
  await refused(undo(n1.id, 96), "changed");
});

test("Undo of an Undo's waiting step takes all its steps, or none once one was sent", async () => {
  const b = await newBridge("qz");
  const w = admin("qz");
  await sync(b, [], [DEF]);
  const r = await send(b, w, "queue.add", { name: "brisk", priority: "high", weight: 1, max_running: null, projects: ["web"] });
  const res = { queue: "q_new", name: "brisk", changed: true, changed_at: "2026-12-16T10:00:08Z", projects: ["web"], old_projects: { web: "q_def" } };
  await answer(b, r.id, res);
  await sync(b, [], [tq("q_new", "brisk", { projects: ["web"], changed_at: res.changed_at })], at(20));
  const states = async (ids: string[]) => (await requestViews(app, w, "qz", ids)).map((v) => v.state);
  const u = await undoRequest(app, w, "qz", r.id, at(21), { signer });
  assert.equal((await undoRequest(app, w, "qz", u.requests[1], at(22), { signer })).undone, true);
  assert.deepEqual(await states(u.requests), ["undone", "undone"]);
  const u2 = await undoRequest(app, w, "qz", r.id, at(23), { signer });
  await owner.update(requests).set({ state: "sent" }).where(sql`id = ${u2.requests[0]}`);
  await refused(undoRequest(app, w, "qz", u2.requests[1], at(24), { signer }), "not-yet");
  assert.deepEqual((await states(u2.requests)).sort(), ["sent", "waiting"]);
});

test("a new name leads to the queue only on the Bridge asked for, and not after another rename", async () => {
  const b = await newBridge("qk");
  await sync(b, [], [DEF, NIGHT]);
  const ws = workspace("qk", app as any);
  const r = await send(b, admin("qk"), "queue.rename", { queue: "q_night", name: "overnight" }, { changed_at: T0 });
  await answer(b, r.id, { queue: "q_night", name: "overnight", changed: true, changed_at: "2026-12-16T10:00:08Z", old_name: "nightly" });
  assert.equal((await renamedTo(ws, `overnight@${b.bridgeId}`, at(20)))?.id, "q_night");
  assert.equal(await renamedTo(ws, "overnight@00000000-0000-4000-8000-000000000000", at(20)), null);
  await sync(b, [], [tq("q_night", "third", { projects: ["api"], changed_at: "2026-12-16T10:00:19Z" })], at(21));
  assert.equal(await renamedTo(ws, "overnight", at(22)), null);
});

test("Undo of a worker's requests: a set pause has none, a resume only while nobody paused it again", async () => {
  const b = await newBridge("qh");
  const w = admin("qh");
  const S1 = "2026-12-16T10:00:08Z";
  const undo = (id: string, s: number) => undoRequest(app, w, "qh", id, at(s), { signer });
  const paused = (k: string, active: boolean) => ({ kind: "pause", key: "host:worker-1", rev: `h${k}`, as_of: clock.toISOString(), data: { scope: "host:worker-1", reason: "manual", since: S1, until: null, set_by: "cli:ops", auto_resume: false, note: "maintenance", active } });
  const p = await send(b, w, "pause_host", { host: "worker-1" });
  await answer(b, p.id, { host: "worker-1", paused: true, since: S1 });
  await refused(undo(p.id, 80), "nothing-to-undo");
  const r = await send(b, w, "resume_host", { host: "worker-1" });
  await answer(b, r.id, { host: "worker-1", paused: false, lifted: true });
  await sync(b, [], [paused("1", true)], at(81));
  await refused(undo(r.id, 82), "changed");
  await sync(b, [], [paused("2", false)], at(83));
  assert.equal((await undo(r.id, 84)).requests.length, 1);
  await refused(undo(r.id, 85), "nothing-to-undo"); // once only
  // an answer about another worker is not undone
  const r2 = await send(b, w, "resume_host", { host: "worker-1" });
  await answer(b, r2.id, { host: "worker-2", paused: false, lifted: true });
  await refused(undo(r2.id, 90), "nothing-to-undo");
});
