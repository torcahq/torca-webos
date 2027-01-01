/**
 * The Held page (bulk approval) and project.set against a real Postgres (`TEST_DATABASE_URL`, a throwaway database; its public schema is dropped and
 * rebuilt). The app asks with the pool of the role torca_app (src/server/requests.ts); the Bridge's calls go through
 * handle() with the pool of torca_ingest. What each role cannot do is tested on the table itself.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { handle } from "../../src/ingest/handle.ts";
import type { Call } from "../../src/ingest/protocol.ts";
import type { Who } from "../../src/server/bridges.ts";
import { findProject, heldList, projectHistory, projectRows } from "../../src/db/held.ts";
import { approveMany, SKIP, undoMany } from "../../src/server/bulk.ts";
import { workspace } from "../../src/db/workspace.ts";
import { askRequest, PROJECT_CHANGED, requestOptions, RequestRefused, undoRequest } from "../../src/server/requests.ts";
import { signerFromSeed } from "../../src/server/signing.ts";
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

const POLICY = { ...golden("hello").policy, requests: [...golden("hello").policy.requests, "project.set"].sort() };
const admin = (org: string, userId = "user_admin1") => who(org, "admin", userId);
const send = (b: B, w: Who, name: string, args: unknown, shown?: unknown, now = clock) => askRequest(app, w, b.org, { bridgeId: b.bridgeId, name, args, shown }, now, { signer });
const D2 = "4c".repeat(32);
const sel = (b: B, ids: number[], digest = DIGEST) => ids.map((id) => ({ bridge: b.bridgeId, id, digest }));
const many = (from: number, n: number, state = "held") => Array.from({ length: n }, (_, i) => [ticket(from + i, state), text(from + i)]).flat();
const project = (name: string, more: Record<string, unknown> = {}) => ({
  kind: "project", key: name, rev: `p-${name}-${JSON.stringify(more)}`, as_of: clock.toISOString(),
  data: { name, weight: 1, max_running: null, queue: null, running: 0, ready: 0, held: 0, set_by: null, set_at: null, digest: "aa".repeat(32), ...more },
});

test("held list and projects: only this workspace's rows, paged in the database", async () => {
  const a = await newBridge("ws-held-a", POLICY);
  const b = await newBridge("ws-held-b", POLICY);
  await sync(a, [], [...many(100, 30), project("web")]);
  await sync(b, [], [project("secret")]);
  await owner.insert(schema.events).values({ orgId: b.org, bridgeId: b.bridgeId, source: "events", id: 1, ts: clock, kind: "cloud.project_set", data: { project: "web", changed: ["weight"] } });
  const wa = workspace(a.org, app as any);
  const wb = workspace(b.org, app as any);
  const p1 = await heldList(wa, { size: 25 });
  assert.equal(p1.total, 31, "30 and #42");
  assert.equal(p1.rows.length, 25);
  const p2 = await heldList(wa, { size: 25, page: "2" });
  assert.equal(p2.rows.length, 6);
  assert.ok(p1.rows.every((r) => r.digest === DIGEST), "the digest a row is approved with");
  const bHeld = await heldList(wb, {});
  assert.deepEqual(bHeld.rows.map((r) => r.id), [42], "B sees only its own held ticket");
  assert.deepEqual((await projectRows(wb)).map((p) => p.name), ["secret"]);
  assert.deepEqual((await projectRows(wa)).map((p) => p.name), ["web"]);
  assert.equal((await findProject(wb, "web")).length, 0, "another workspace's project is never found");
  assert.equal((await projectHistory(wa, { bridgeId: a.bridgeId, name: "web" }, 1)).total, 0, "nor its events");
  assert.equal((await projectHistory(wa, { bridgeId: b.bridgeId, name: "web" }, 1)).total, 0, "not even with its Bridge id");
  // a selection naming another workspace's tickets is not asked
  await refused(approveMany(app, who(a.org), a.org, sel(b, [42]), clock, { signer }), "no-bridge");
});

test("bulk approval: 120 tickets in three requests; a text changed after selecting is skipped", async () => {
  const b = await newBridge("ws-bulk", POLICY);
  await sync(b, [], many(1000, 120));
  // #1005's text changed after it was selected; #1006 was approved elsewhere meanwhile
  await sync(b, [], [ticket(1005, "held", D2, "2026-12-16T09:56:00Z"), text(1005, D2, "2"), ticket(1006, "ready")]);
  const r = await approveMany(app, who(b.org), b.org, sel(b, Array.from({ length: 120 }, (_, i) => 1000 + i)), clock, { signer });
  assert.equal(r.selected, 120);
  assert.deepEqual(r.skipped.map((s) => s.id).sort(), [1005, 1006]);
  assert.match(r.skipped.find((s) => s.id === 1005)!.reason, /changed after you selected it/);
  assert.deepEqual(r.requests.map((x) => x.tickets.length), [50, 50, 18]);
  assert.ok(!r.requests.some((x) => x.tickets.includes(1005)), "never sent");
  const rows = await owner.select().from(requests).where(sql`id in (${sql.join(r.requests.map((x) => sql`${x.id}`), sql`, `)})`);
  assert.ok(rows.every((x) => x.name === "ticket.approve" && x.state === "waiting" && x.askedBy === "user_member1"));
  // Undo within 5 s: none is sent
  const u = await undoMany(app, who(b.org), b.org, r.requests.map((x) => x.id), at(1), { signer });
  assert.equal(u.never_sent, 3);
  const after = await owner.select({ state: requests.state }).from(requests).where(sql`id in (${sql.join(r.requests.map((x) => sql`${x.id}`), sql`, `)})`);
  assert.ok(after.every((x) => x.state === "undone"));
  // someone else cannot undo it
  await refused(undoMany(app, who(b.org, "member", "user_other"), b.org, [r.requests[0].id], at(1), { signer }), "not-found");
});

test("bulk approval: some requests refused; Undo after some agents started holds only the rest", async () => {
  const b = await newBridge("ws-bulk-undo", POLICY);
  await sync(b, [], many(2000, 60));
  const r = await approveMany(app, who(b.org), b.org, sel(b, Array.from({ length: 60 }, (_, i) => 2000 + i)), clock, { signer });
  assert.equal(r.requests.length, 2);
  const [r1, r2] = r.requests;
  await sync(b, [], [], at(6)); // both go out
  await sync(b, [
    { id: r1.id, state: "done", refusal: null, result: { approved: r1.tickets, unchanged: [], skipped: [] }, finished_at: at(9).toISOString() },
    { id: r2.id, state: "refused", refusal: { code: "changed", reason: "the store was busy" }, result: { approved: [], unchanged: [], skipped: [] }, finished_at: at(9).toISOString() },
  ], [ticket(2000, "running"), ticket(2001, "claimed"), ...r1.tickets.slice(2).map((id) => ticket(id, "ready"))], at(10));
  const u = await undoMany(app, who(b.org), b.org, [r1.id, r2.id], at(20), { signer });
  assert.equal(u.never_sent, 0);
  assert.deepEqual(u.started.map((s) => s.id), [2000, 2001]);
  assert.match(u.started[0].reason, /has started/);
  assert.equal(u.requests.length, 1, "the refused request has nothing to undo");
  assert.deepEqual(u.requests[0].tickets, r1.tickets.slice(2));
  const [hold] = await owner.select().from(requests).where(eq(requests.id, u.requests[0].id));
  assert.equal(hold.name, "ticket.hold");
  assert.equal(hold.undoes, r1.id);
  await refused(undoMany(app, who(b.org), b.org, [r1.id, r2.id], at(21), { signer }), "nothing-to-undo"); // once only
  await refused(undoRequest(app, who(b.org), b.org, r1.id, at(21), { signer }), "nothing-to-undo");
  // too late after 10 minutes (the first Undo was taken back)
  await undoRequest(app, who(b.org), b.org, u.requests[0].id, at(22), { signer });
  await refused(undoMany(app, who(b.org), b.org, [r1.id], at(11 * 60), { signer }), "too-late");
});

test("a member may approve and may not change a project, also called directly; admins send project.set with its digest", async () => {
  const b = await newBridge("ws-project", POLICY);
  await sync(b, [], [project("web", { weight: 2, max_running: 3, digest: "bb".repeat(32) })]);
  const m = who(b.org);
  assert.ok((await requestOptions(app, m, b.org, b.bridgeId)).may.includes("ticket.approve"));
  assert.ok(!(await requestOptions(app, m, b.org, b.bridgeId)).may.includes("project.set"));
  assert.ok((await requestOptions(app, admin(b.org), b.org, b.bridgeId)).may.includes("project.set"));
  const before = await rowCount();
  await refused(send(b, m, "project.set", { project: "web", weight: 5 }, { digest: "bb".repeat(32) }), "not-admin");
  assert.equal(await rowCount(), before, "nothing signed or stored");
  // arguments: left out keeps, null is no limit; never 0, never set and reset at once
  await refused(send(b, admin(b.org), "project.set", { project: "web", max_running: 0 }, { digest: "bb".repeat(32) }), "bad-args");
  await refused(send(b, admin(b.org), "project.set", { project: "web", weight: 2, reset: ["weight"] }, { digest: "bb".repeat(32) }), "bad-args");
  await refused(send(b, admin(b.org), "project.set", { project: "web" }, { digest: "bb".repeat(32) }), "bad-args");
  await refused(send(b, admin(b.org), "project.set", { project: "web", weight: 5 }, { digest: "cc".repeat(32) }), "changed");
  const ok = await send(b, admin(b.org), "project.set", { project: "web", max_running: null }, { digest: "bb".repeat(32) });
  const [row] = await owner.select().from(requests).where(eq(requests.id, ok.id));
  assert.deepEqual(row.args, { project: "web", max_running: null });
  assert.deepEqual(row.expect, { state: null, changed_at: null, digest: "bb".repeat(32) });
  const kept = await send(b, admin(b.org), "project.set", { project: "web", weight: 4 }, { digest: "bb".repeat(32) }, at(1));
  const [k] = await owner.select().from(requests).where(eq(requests.id, kept.id));
  assert.ok(!("max_running" in k.args), "a limit left out is not sent");
  // done: Undo puts the old value back and the unset ones to the file, guarded by the result's digest
  await sync(b, [], [], at(6));
  await sync(b, [{ id: kept.id, state: "done", refusal: null, result: { project: "web", changed: true, queue: null, weight: 4, max_running: 3, set_at: at(8).toISOString(), digest: "dd".repeat(32), old: {}, old_unset: ["weight"] }, finished_at: at(9).toISOString() }], [project("web", { weight: 4, max_running: 3, set_by: "cloud:user_admin1", set_at: at(8).toISOString(), digest: "dd".repeat(32) })], at(10));
  const un = await undoRequest(app, admin(b.org), b.org, kept.id, at(20), { signer });
  const [rev] = await owner.select().from(requests).where(eq(requests.id, un.requests[0]));
  assert.deepEqual(rev.args, { project: "web", reset: ["weight"] });
  assert.equal(rev.expect.digest, "dd".repeat(32));
  assert.equal(PROJECT_CHANGED, "This project changed while you were looking at it.");
});

test("bulk Undo: two clicks give one, only what the request named, and nothing when a part is on its way", async () => {
  const b = await newBridge("ws-bulk-once", POLICY);
  const w = who(b.org);
  await sync(b, [], many(3000, 60));
  const r = await approveMany(app, w, b.org, sel(b, Array.from({ length: 60 }, (_, i) => 3000 + i)), clock, { signer });
  const [r1, r2] = r.requests;
  const undo = (s: number) => undoMany(app, w, b.org, [r1.id, r2.id], at(s), { signer });
  const state = async (id: string) => (await owner.select().from(requests).where(eq(requests.id, id)))[0].state;
  await owner.update(requests).set({ state: "sent" }).where(eq(requests.id, r2.id));
  await refused(undo(2), "not-yet");
  assert.equal(await state(r1.id), "waiting", "nothing half undone");
  await sync(b, [], [], at(6));
  await sync(b, [
    { id: r1.id, state: "done", refusal: null, result: { approved: [...r1.tickets, 42], unchanged: [], skipped: [] }, finished_at: at(9).toISOString() },
    { id: r2.id, state: "done", refusal: null, result: { approved: r2.tickets, unchanged: [], skipped: [] }, finished_at: at(9).toISOString() },
  ], [], at(10));
  const two = await Promise.allSettled([undo(20), undo(20)]);
  assert.deepEqual(two.map((x) => x.status).sort(), ["fulfilled", "rejected"]);
  const holds = await owner.select().from(requests).where(sql`undoes in (${r1.id}, ${r2.id})`);
  assert.equal(holds.length, 2, "one hold per request");
  assert.ok(!holds.some((h) => (h.args as any).ticket_ids.includes(42)), "a ticket the request did not name is left alone");
});

test("bulk approval: a part that cannot be asked leaves none; a Bridge that takes no approval is skipped", async () => {
  const a = await newBridge("ws-bulk-two", POLICY);
  const no = await newBridge("ws-bulk-two", { ...POLICY, requests: ["ticket.hold"] });
  const quiet = await newBridge("ws-bulk-two", { ...POLICY, share: (POLICY.share as string[]).filter((x) => x !== "tickets") });
  await sync(a, [], many(4000, 60));
  const w = who(a.org);
  const r = await approveMany(app, w, a.org, [...sel(a, [4000]), ...sel(no, [42]), ...sel(quiet, [42])], clock, { signer });
  assert.deepEqual(r.requests.map((x) => x.tickets), [[4000]]);
  assert.deepEqual(new Map(r.skipped.map((s) => [s.bridge_id, s.reason])), new Map([[no.bridgeId, SKIP.notTaken], [quiet.bridgeId, SKIP.notShared]]));
  // 98 more open requests: the first part of two still fits, the second does not
  const [one] = await owner.select().from(requests).where(eq(requests.id, r.requests[0].id));
  await owner.insert(requests).values(Array.from({ length: 98 }, (_, i) => ({ ...one, id: one.id.slice(0, 22) + (one.id[22] === "Z" ? "Y" : "Z") + String(100 + i) })));
  const before = await rowCount();
  await refused(approveMany(app, w, a.org, sel(a, Array.from({ length: 59 }, (_, i) => 4001 + i)), at(1), { signer }), "too-many");
  assert.equal(await rowCount(), before, "no part is left");
});

test("bulk Undo while the Bridge syncs: no deadlock, and whole every time", async () => {
  const b = await newBridge("ws-bulk-race", POLICY);
  const w = who(b.org);
  await sync(b, [], many(5000, 60));
  for (let i = 0; i < 15; i++) {
    const t = i * 60;
    const r = await approveMany(app, w, b.org, sel(b, Array.from({ length: 60 }, (_, k) => 5000 + k)), at(t), { signer });
    const [r1, r2] = r.requests;
    await owner.update(requests).set({ state: "sent" }).where(eq(requests.id, r1.id));
    await owner.update(requests).set({ state: "done", finishedAt: at(t + 5), result: { result: { approved: r1.tickets } } }).where(eq(requests.id, r1.id));
    const [u] = await Promise.allSettled([undoMany(app, w, b.org, [r1.id, r2.id], at(t + 20), { signer }), sync(b, [], [], at(t + 20))]);
    if (u.status === "rejected") assert.ok(u.reason instanceof RequestRefused && u.reason.why === "not-yet", String(u.reason)); // the sync was first
    const [second] = await owner.select().from(requests).where(eq(requests.id, r2.id));
    const holds = await owner.select().from(requests).where(sql`undoes in (${r1.id}, ${r2.id})`);
    assert.deepEqual([second.state, holds.length], u.status === "fulfilled" ? ["undone", 1] : ["sent", 0]);
    await owner.delete(requests).where(eq(requests.bridgeId, b.bridgeId));
  }
});
