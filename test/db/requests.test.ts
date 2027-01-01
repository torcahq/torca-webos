/**
 * Signed requests against a real Postgres (`TEST_DATABASE_URL`, a throwaway database; its public schema is dropped and
 * rebuilt). The app asks with the pool of the role torca_app (src/server/requests.ts); the Bridge's calls go through
 * handle() with the pool of torca_ingest. What each role cannot do is tested on the table itself.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";
import { createPublicKey, verify } from "node:crypto";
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
import { askRequest, requestOptions, requestPage, requestViews, RequestRefused, undoRequest } from "../../src/server/requests.ts";
import { signedBytes, signerFromSeed } from "../../src/server/signing.ts";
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
const SHOWN = { state: "ready", changed_at: "2026-12-16T09:55:00.123Z" };
const refused = async (p: Promise<unknown>, why: string) => {
  await assert.rejects(p, (e: unknown) => e instanceof RequestRefused && e.why === why, why);
};
const rowCount = async () => Number((await owner.execute<{ n: number }>(sql`select count(*)::int as n from requests`)).rows[0].n);
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const pub = createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(signer.publicKey, "base64url")]), format: "der", type: "spki" });

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});
after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("a member's approval is signed, waits out its Undo window, then goes out byte for byte until a result", async () => {
  const b = await newBridge("wa");
  const r = await askRequest(app, who("wa"), "wa", { bridgeId: b.bridgeId, name: "ticket.approve", args: { tickets: [{ id: 42, digest: DIGEST }] } }, clock);
  const [row] = await owner.select().from(requests).where(sql`id = ${r.id}`);
  assert.equal(row.state, "waiting");
  const obj = JSON.parse(row.signed);
  assert.equal(obj.created_by, "cloud:user_member1");
  assert.ok(verify(null, signedBytes(obj), pub, Buffer.from(obj.signature, "base64url")), "the stored object verifies");
  assert.equal(Date.parse(obj.expires_at) - Date.parse(obj.created_at), 5 * 60_000);
  // inside the Undo window: not sent, but the Bridge is asked back soon
  const s0 = await sync(b, [], [], at(2));
  assert.deepEqual(s0.body.requests, []);
  assert.equal(s0.body.next_interval_s, 3);
  const s1 = await sync(b, [], [], at(6));
  assert.equal(s1.body.requests.length, 1);
  assert.ok(s1.text.includes(row.signed), "the text sent is the text signed");
  // the answer got lost: sent again
  const s2 = await sync(b, [], [], at(9));
  assert.ok(s2.text.includes(row.signed));
  // the result: done, and never sent again
  await sync(b, [{ id: r.id, state: "done", refusal: null, result: { approved: [42], unchanged: [], skipped: [] }, finished_at: at(10).toISOString() }], [], at(10));
  const s3 = await sync(b, [], [], at(12));
  assert.deepEqual(s3.body.requests, []);
  const [v] = await requestViews(app, who("wa"), "wa", [r.id]);
  assert.equal(v.state, "done");
  assert.deepEqual(v.result, { approved: [42], unchanged: [], skipped: [] });
  // one log line per state, none with the arguments or the digest
  const lines = logged.filter((l) => l.includes(r.id));
  assert.ok(lines.length >= 2);
  for (const l of [...lines, ...logged]) assert.ok(!l.includes(DIGEST) && !l.includes(KEY.slice(9)), "no digest, no key in a log");
});

test("nothing is signed for a refused ask", async () => {
  const b = await newBridge("wb");
  const other = await newBridge("wc");
  const before = await rowCount();
  const ask = (w: Who, ws: string, name: unknown, args: unknown, bridgeId = b.bridgeId, shown?: unknown) => askRequest(app, w, ws, { bridgeId, name, args, shown }, clock);
  await refused(ask(who("wb"), "wb", "pause_host", { host: "worker-1" }), "not-admin");
  await refused(ask({ userId: null, workspaceId: null, role: null }, "wb", "ticket.hold", { ticket_ids: [43] }), "signed-out");
  await refused(ask(who("wc"), "wb", "ticket.hold", { ticket_ids: [43] }), "no-workspace"); // a user of another workspace
  await refused(ask(who("wb"), "wb", "ticket.hold", { ticket_ids: [43] }, other.bridgeId), "no-bridge"); // another workspace's Bridge
  await refused(ask(who("wb"), "wb", "ticket.cancel", { ticket_id: 43 }), "unknown-name");
  await refused(ask(who("wb", "admin"), "wb", "queue.add", {}), "bad-args");
  await refused(ask(who("wb", "admin"), "wb", "project.set", { project: "web", weight: 2 }), "not-taken"); // known since QUEUES-UI-HELD; this Bridge does not take it
  await refused(ask(who("wb"), "wb", "ticket.hold", { ticket_ids: [43], extra: 1 }), "bad-args");
  await refused(ask(who("wb"), "wb", "ticket.hold", { ticket_ids: ["43"] }), "bad-args");
  await refused(ask(who("wb"), "wb", "ticket.hold", { ticket_ids: [999] }), "not-found");
  await refused(ask(who("wb", "admin"), "wb", "pause_host", { host: "worker-9" }), "not-found");
  await refused(ask(who("wb"), "wb", "ticket.approve", { tickets: [{ id: 42, digest: "a0".repeat(32) }] }), "changed"); // a digest that no longer fits
  await refused(ask(who("wb"), "wb", "ticket.move", { ticket_id: 43, to: "top" }, b.bridgeId, { ...SHOWN, changed_at: "2026-12-16T09:00:00Z" }), "changed");
  await refused(ask(who("wb"), "wb", "ticket.move", { ticket_id: 43, to: "top" }, b.bridgeId, { ...SHOWN, state: "held" }), "changed");
  await refused(ask(who("wb"), "wb", "ticket.move", { ticket_id: 43, to: "top" }), "bad-args"); // nothing shown
  // a name not in the Bridge's policy
  const old = await newBridge("wb", { ...golden("hello").policy, requests: ["ticket.hold"] });
  await refused(ask(who("wb"), "wb", "ticket.move", { ticket_id: 43, to: "top" }, old.bridgeId, SHOWN), "not-taken");
  // no key: nothing at all
  await refused(askRequest(app, who("wb"), "wb", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock, { signer: null }), "off");
  assert.equal(await rowCount(), before, "no row for any of them");
  // and the right one goes through, with expect from the stored ticket
  const ok = await ask(who("wb"), "wb", "ticket.move", { ticket_id: 43, to: "top" }, b.bridgeId, SHOWN);
  const [row] = await owner.select().from(requests).where(sql`id = ${(ok as any).id}`);
  assert.deepEqual(JSON.parse(row.signed).expect, { state: "ready", changed_at: "2026-12-16T09:55:00.123456Z", digest: null });
});

test("an approval needs the text on the page to be the ticket's present text, and shared", async () => {
  const D2 = "a0".repeat(32);
  const b = await newBridge("wk");
  const approve = (br: B, digest: string) => askRequest(app, who("wk"), "wk", { bridgeId: br.bridgeId, name: "ticket.approve", args: { tickets: [{ id: 42, digest }] } }, clock);
  // the ticket's new digest came before its new text: the page still shows the old body
  await sync(b, [], [ticket(42, "held", D2)]);
  await refused(approve(b, D2), "changed");
  await refused(approve(b, DIGEST), "changed");
  await sync(b, [], [text(42, D2)]);
  assert.equal((await approve(b, D2)).state, "waiting");
  // no text has come for this ticket
  await owner.execute(sql`delete from records where bridge_id = ${b.bridgeId} and kind = 'ticket_text' and key = '42'`);
  await refused(approve(b, D2), "not-shown");
  // a Bridge that shares no texts: no Approve button, and none signed
  const quiet = await newBridge("wk", { ...golden("hello").policy, share: [] });
  await refused(approve(quiet, DIGEST), "not-shown");
  const o = await requestOptions(app, who("wk"), "wk", quiet.bridgeId);
  assert.ok(o.takes.includes("ticket.approve") && !o.may.includes("ticket.approve") && o.may.includes("ticket.hold"));
  assert.match(o.bridge_name ?? "", /^b\d+$/, "two Bridges: the buttons say which one");
});

test("Undo of a priority takes back that change only, in one guarded request", async () => {
  const b = await newBridge("wl");
  const w = who("wl");
  const change = async (s: number) => {
    const r = await askRequest(app, w, "wl", { bridgeId: b.bridgeId, name: "ticket.set_priority", args: { ticket_id: 43, priority: "high" }, shown: SHOWN }, at(s));
    await sync(b, [], [], at(s + 6));
    await sync(b, [{ id: r.id, state: "done", result: { ticket_id: 43, changed: true, old_priority: 50, priority: 75, old_band: "normal", band: "high", old_before: 42 }, finished_at: at(s + 7).toISOString() }], [], at(s + 7));
    return r.id;
  };
  const now43 = (priority: number, updated: string) => { const t = ticket(43, "ready", DIGEST, updated); return { ...t, rev: `${t.rev}-${priority}`, data: { ...t.data, priority } }; };
  const id = await change(0);
  await refused(undoRequest(app, w, "wl", id, at(8)), "not-yet"); // the copy has the ticket as it was
  await sync(b, [], [now43(75, "2026-12-16T10:00:06.900000Z")], at(9));
  const u = await undoRequest(app, w, "wl", id, at(10));
  assert.ok(!u.undone && u.requests.length === 1);
  const [row] = await owner.select().from(requests).where(sql`id = ${u.requests[0]}`);
  assert.equal(row.name, "ticket.move");
  assert.deepEqual(row.args, { ticket_id: 43, before: 42 });
  assert.deepEqual(JSON.parse(row.signed).expect, { state: "ready", changed_at: "2026-12-16T10:00:06.900000Z", digest: null });
  await refused(undoRequest(app, w, "wl", id, at(11)), "nothing-to-undo"); // one Undo at a time
  await undoRequest(app, w, "wl", u.requests[0], at(12)); // taken back in its 5 s: the first can be undone again
  // someone changed it again: their change stays, also when the priority is the same
  await sync(b, [], [now43(20, "2026-12-16T10:00:30Z")], at(31));
  await refused(undoRequest(app, w, "wl", id, at(32)), "changed");
  await sync(b, [], [now43(75, "2026-12-16T10:00:40Z")], at(41));
  await refused(undoRequest(app, w, "wl", id, at(42)), "changed");
});

test("a waiting request is not sent once the Bridge takes it no longer, or has a new epoch", async () => {
  const b = await newBridge("wm");
  const hold = () => askRequest(app, who("wm"), "wm", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  const hello = async (epoch: string, reqs: string[]) => { const h = await call("hello", b.token, { ...golden("hello"), epoch, instance_id: b.instance_id, policy: { ...golden("hello").policy, requests: reqs } }, at(3)); assert.equal(h.status, 200, h.text); };
  const r = await hold();
  await hello(b.epoch, ["ticket.approve"]); // the setting was changed inside the Undo window
  assert.deepEqual((await sync(b, [], [], at(6))).body.requests, []);
  assert.equal((await requestViews(app, who("wm"), "wm", [r.id]))[0].state, "expired");
  await hello(b.epoch, ["ticket.hold"]);
  const r2 = await hold();
  await hello("epoch-new", ["ticket.hold"]);
  b.epoch = "epoch-new";
  assert.deepEqual((await sync(b, [], [], at(6))).body.requests, []);
  assert.equal((await requestViews(app, who("wm"), "wm", [r2.id]))[0].state, "expired");
});

test("the limit of open requests holds when many are asked at once", async () => {
  const b = await newBridge("wn");
  const all = await Promise.allSettled(Array.from({ length: 104 }, (_, i) => askRequest(app, who("wn"), "wn", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, new Date(clock.getTime() + i))));
  assert.equal(all.filter((x) => x.status === "fulfilled").length, 100);
});

test("a Bridge of torca 1.5 or older: host_actions is the two host requests", async () => {
  const b = await newBridge("wd", { accept: ["tickets"], share: ["tickets"], host_actions: true });
  const o = await requestOptions(app, who("wd", "admin"), "wd", b.bridgeId);
  assert.deepEqual(o.takes, ["pause_host", "resume_host"]);
  assert.deepEqual(o.may, ["pause_host", "resume_host"]);
  const m = await requestOptions(app, who("wd"), "wd", b.bridgeId);
  assert.deepEqual(m.may, [], "a member may not pause a worker");
  const off = await requestOptions(app, who("wd"), "wd", b.bridgeId, {});
  assert.equal(off.on, false);
  assert.deepEqual(off.may, []);
});

test("Undo at the last moment: undone is never sent; sent cannot be undone", async () => {
  const b = await newBridge("we");
  const r = await askRequest(app, who("we"), "we", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  // the Undo and the sync race; whichever comes first wins, never both
  const [u, s] = await Promise.allSettled([undoRequest(app, who("we"), "we", r.id, at(4.999)), sync(b, [], [], at(5))]);
  const [row] = await owner.select().from(requests).where(sql`id = ${r.id}`);
  if (u.status === "fulfilled") {
    assert.equal(row.state, "undone");
    assert.ok(s.status === "fulfilled" && !s.value.text.includes(r.id));
    const again = await sync(b, [], [], at(7));
    assert.ok(!again.text.includes(r.id), "an undone request is never sent");
  } else {
    assert.equal(row.state, "sent");
  }
  // a request that has gone out: Undo waits for its result
  const r2 = await askRequest(app, who("we"), "we", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  await sync(b, [], [], at(6));
  await refused(undoRequest(app, who("we"), "we", r2.id, at(7)), "not-yet");
  // another user cannot undo it
  await refused(undoRequest(app, who("we", "member", "user_other"), "we", r2.id, at(7)), "not-found");
  // done: the Undo is the reverse, built from the result
  await sync(b, [{ id: r2.id, state: "done", result: { held: [43], unchanged: [], skipped: [] }, finished_at: at(8).toISOString() }], [], at(8));
  await refused(undoRequest(app, who("we"), "we", r2.id, at(9), { shownDigests: { "43": "a0".repeat(32) } }), "changed");
  const back = await undoRequest(app, who("we"), "we", r2.id, at(9), { shownDigests: { "43": DIGEST } });
  assert.equal(back.requests.length, 1);
  const [rev] = await owner.select().from(requests).where(sql`id = ${back.requests[0]}`);
  assert.equal(rev.name, "ticket.approve");
  assert.equal(rev.undoes, r2.id);
});

test("results count only from the Bridge the request was for, once; unknown ids change nothing", async () => {
  const b = await newBridge("wf");
  const c = await newBridge("wf");
  const r = await askRequest(app, who("wf"), "wf", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  await sync(b, [], [], at(6));
  // from another Bridge of the same workspace
  await sync(c, [{ id: r.id, state: "refused", refusal: { code: "changed", reason: "forged" }, result: {}, finished_at: at(7).toISOString() }], [], at(7));
  assert.equal((await owner.select().from(requests).where(sql`id = ${r.id}`))[0].state, "sent");
  // unknown id
  await sync(b, [{ id: "01JFX7C9SY5G6T7V8W9X0Y1Z2A", state: "done", result: {}, finished_at: at(7).toISOString() }], [], at(7));
  // the real one, twice: the first counts
  const res = { id: r.id, state: "refused", refusal: { code: "changed", reason: "This ticket changed while you were looking at it." }, result: { held: [], unchanged: [], skipped: [] }, finished_at: at(8).toISOString() };
  await sync(b, [res], [], at(8));
  await sync(b, [{ ...res, state: "done", refusal: null }], [], at(9));
  const [v] = await requestViews(app, who("wf"), "wf", [r.id]);
  assert.equal(v.state, "refused");
  assert.equal(v.reason, "This ticket changed while you were looking at it.");
});

test("two syncs at once; expiry; and a request never outlives its life", async () => {
  const b = await newBridge("wg");
  const ids: string[] = [];
  for (let i = 0; i < 12; i++) ids.push((await askRequest(app, who("wg"), "wg", { bridgeId: b.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, new Date(clock.getTime() + i))).id);
  const [s1, s2] = await Promise.all([sync(b, [], [], at(6)), sync(b, [], [], at(6))]);
  assert.equal(s1.body.requests.length, 10, "at most 10 per answer");
  assert.equal(s2.body.requests.length, 10);
  assert.deepEqual(s1.body.requests.map((r: any) => r.id), ids.slice(0, 10), "oldest first");
  const late = await sync(b, [], [], at(301));
  assert.deepEqual(late.body.requests, [], "past its life: never sent again");
  const views = await requestViews(app, who("wg"), "wg", ids);
  assert.ok(views.every((v) => v.state === "expired"));
  // a result for one that went out still counts
  await sync(b, [{ id: ids[0], state: "done", result: { held: [43] }, finished_at: at(302).toISOString() }], [], at(302));
  assert.equal((await requestViews(app, who("wg"), "wg", [ids[0]]))[0].state, "done");
  assert.equal(late.body.next_interval_s >= 1, true);
});

test("every read is limited to the workspace, and the list is paged", async () => {
  const a = await newBridge("wi");
  const x = await newBridge("wj");
  const mine = await askRequest(app, who("wi"), "wi", { bridgeId: a.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  const theirs = await askRequest(app, who("wj"), "wj", { bridgeId: x.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, clock);
  assert.deepEqual((await requestViews(app, who("wi"), "wi", [mine.id, theirs.id])).map((v) => v.id), [mine.id]);
  await refused(requestViews(app, who("wj"), "wi", [mine.id]), "no-workspace");
  await refused(requestOptions(app, who("wi"), "wi", x.bridgeId), "no-bridge");
  await refused(undoRequest(app, who("wi"), "wi", theirs.id, clock), "not-found");
  // the other Bridge never gets this workspace's request
  const s = await sync(x, [], [], at(6));
  assert.ok(!s.text.includes(mine.id));
  for (let i = 0; i < 4; i++) await askRequest(app, who("wi"), "wi", { bridgeId: a.bridgeId, name: "ticket.hold", args: { ticket_ids: [43] } }, at(10 + i));
  const p1 = await requestPage(app, who("wi"), "wi", { limit: 3 });
  assert.equal(p1.rows.length, 3);
  const p2 = await requestPage(app, who("wi"), "wi", { limit: 3, before: p1.next! });
  assert.equal(p2.rows.length, 2);
  assert.ok([...p1.rows, ...p2.rows].every((v) => v.bridge_id === a.bridgeId));
  assert.ok(!JSON.stringify([...p1.rows, ...p2.rows]).includes("signature"), "the signed text never leaves the server");
});
