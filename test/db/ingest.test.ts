/**
 * Acceptance tests of R3-ONE-INGEST (the connect API `/connect/v1/*`) against a real Postgres: `TEST_DATABASE_URL`
 * (a throwaway database; its public schema is dropped and rebuilt). Calls go through handle(), the same function the
 * route handlers call, with the pool of the role torca_ingest; tokens are made with the role torca_app.
 * Golden messages: test/contracts/cloud/ (copies of the torca repo's tests/contracts/cloud/).
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { handle } from "../../src/ingest/handle.ts";
import { CALLS_PER_MINUTE, check, type Call } from "../../src/ingest/protocol.ts";
import { parseSettings, pushRules, saveSettings, SettingsInputError } from "../../src/server/settings.ts";
import { createToken, revokeToken } from "../../src/server/tokens.ts";

const { bridges, DEFAULT_WORKSPACE_ID } = schema;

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
const logs: Record<string, unknown>[] = [];

/** One call through handle(), as the route handler makes it. */
async function call(c: Call, token: string, body: unknown, o: { now?: Date; headers?: Record<string, string>; raw?: Uint8Array } = {}) {
  const req = new Request(`http://localhost/connect/v1/${c}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...o.headers },
    body: o.raw ? new Uint8Array(o.raw) : JSON.stringify(body),
  });
  const res = await handle(c, req, { db: ingest, now: () => o.now ?? NOW, log: (l) => logs.push(l) });
  return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, any> };
}

/** A Bridge with a fresh token. */
async function newBridge(name: string) {
  const [b] = await app.insert(bridges).values({ orgId: DEFAULT_WORKSPACE_ID, name }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.id, now: new Date(NOW.getTime() - 60_000) });
  return { bridgeId: b.id, token: t.token, tokenId: t.id };
}

/** Everything copied from one Bridge, as comparable text (sync_state without its heartbeat columns). */
async function copyOf(bridgeId: string) {
  const out: Record<string, unknown[]> = {};
  for (const t of schema.COPIED_TABLES) {
    const r = await owner.execute(sql`select * from ${sql.identifier(t)} where bridge_id = ${bridgeId} order by 1, 2, 3, 4`);
    out[t] = r.rows.map((row) => {
      const x = { ...row } as Record<string, unknown>;
      if (t === "sync_state") {
        delete x.synced_at;
        delete x.took_ms;
      }
      return JSON.stringify(x);
    });
  }
  return out;
}
const count = async (table: string, bridgeId: string) =>
  (await owner.execute<{ n: number }>(sql`select count(*)::int n from ${sql.identifier(table)} where bridge_id = ${bridgeId}`)).rows[0].n;

const sync0 = () => golden("sync");
const hello0 = () => golden("hello");

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("golden examples are stored", async () => {
  const b = await newBridge("Golden");
  const h = await call("hello", b.token, hello0());
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.equal(check({ $ref: "#/$defs/HelloAnswer" }, h.body), null);
  assert.equal(h.body.message, "hello_answer");
  assert.equal(h.body.bridge_id, b.bridgeId);
  assert.equal(h.body.bridge_name, "Golden");
  assert.deepEqual(h.body.keys, []);
  assert.deepEqual(h.body.intervals, { watched_s: 30, working_s: 30, idle_s: 30 });
  assert.equal(h.body.limits.max_body_bytes, 1_048_576);
  assert.deepEqual(h.body.position, { events: 0, ticket_events: 0 });
  const [br] = await owner.select().from(bridges).where(eq(bridges.id, b.bridgeId));
  assert.equal(br.connected, true);

  const s = await call("sync", b.token, sync0());
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(check({ $ref: "#/$defs/SyncAnswer" }, s.body), null);
  assert.deepEqual(s.body.position, { events: 1201, ticket_events: 311 });
  assert.deepEqual([s.body.requests, s.body.topics, s.body.next_interval_s], [[], [], 30]);

  // every kind of the golden sync is in `records`, owned by the token's Bridge and workspace
  const recs = await owner.execute<{ kind: string; org_id: string }>(sql`select kind, org_id from records where bridge_id = ${b.bridgeId} order by kind`);
  assert.deepEqual(recs.rows.map((r) => r.kind), ["budget", "host", "notice", "pause", "plan", "project", "queue", "quota", "result", "run", "sample", "ticket", "ticket_text", "tqueue"]);
  assert.ok(recs.rows.every((r) => r.org_id === DEFAULT_WORKSPACE_ID));
  // the kinds with a table of their own
  const one = async (q: ReturnType<typeof sql>) => (await owner.execute(q)).rows[0] as Record<string, any>;
  const host = await one(sql`select * from hosts where bridge_id = ${b.bridgeId}`);
  assert.deepEqual([host.name, host.accepting, host.slots_used, host.slots_limit, host.scratch_free_gb, host.report_age_s, host.stale], ["worker-1", true, 1, 2, 120.5, 60, false]);
  assert.equal(host.runners[0].name, "claude");
  assert.deepEqual(Object.keys(host.guards[0]).sort(), ["detail", "name", "ok"]);
  const ticket = await one(sql`select * from tickets where bridge_id = ${b.bridgeId}`);
  assert.deepEqual([ticket.id, ticket.state, ticket.title, ticket.project, ticket.after_ids, ticket.branch], [42, "running", "Add a dark mode toggle", "web", [41], "torca/42-dark-mode"]);
  const run = await one(sql`select * from runs where bridge_id = ${b.bridgeId}`);
  assert.deepEqual([run.job_key, run.run_id, run.ticket_id, run.project, run.phase, run.host], ["t42-r1", "0b5e7c3a-run-1", 42, "web", "agent_running", "worker-1"]);
  const route = await one(sql`select * from routes where bridge_id = ${b.bridgeId}`);
  assert.deepEqual([route.route, route.unstarted], ["default", 3]);
  const sample = await one(sql`select * from samples where bridge_id = ${b.bridgeId}`);
  assert.deepEqual([sample.slots_used, sample.slots_total, sample.ready, sample.active_runs, sample.hosts_reporting], [1, 2, 3, 1, 1]);
  const ev = await owner.execute<{ source: string; id: number; kind: string }>(sql`select source, id, kind from events where bridge_id = ${b.bridgeId} order by source`);
  assert.deepEqual(ev.rows, [{ source: "events", id: 1201, kind: "job.started" }, { source: "ticket_events", id: 311, kind: "ticket.state" }]);
  const st = await one(sql`select * from sync_state where bridge_id = ${b.bridgeId}`);
  assert.equal(st.bridge, "Golden");
  assert.deepEqual(st.pauses.map((p: { scope: string }) => p.scope), ["runner:claude"]);
  assert.deepEqual(st.budgets.map((x: { scope: string; window: string; usd: number }) => [x.scope, x.window, x.usd]), [["project:web", "day", 4.25]]);
  const text = await one(sql`select data from records where bridge_id = ${b.bridgeId} and kind = 'ticket_text'`);
  assert.equal(text.data.body, "Add a toggle in the settings page.");

  // a kind the service does not know is ignored, not refused and not stored
  const unknown = { ...sync0(), records: [{ kind: "future_kind", key: "k", rev: "r", as_of: "2026-12-16T10:00:00Z", data: { anything: [1] } }], events: [], removed: [] };
  assert.equal((await call("sync", b.token, unknown)).status, 200);
  assert.equal(await count("records", b.bridgeId), 14);

  const bye = await call("bye", b.token, golden("bye"));
  assert.equal(bye.status, 200);
  assert.deepEqual(bye.body, golden("bye_answer"));
  const [br2] = await owner.select().from(bridges).where(eq(bridges.id, b.bridgeId));
  assert.equal(br2.connected, false);

  // a later hello of the same epoch goes on from the stored events
  const again = await call("hello", b.token, hello0());
  assert.deepEqual(again.body.position, { events: 1201, ticket_events: 311 });

  // nothing in the logs but ids, counts and reasons
  const text2 = JSON.stringify(logs);
  assert.ok(!text2.includes(b.token) && !text2.includes(b.token.slice(8, 30)), "a token reached the logs");
  assert.ok(!text2.includes("dark mode") && !text2.includes("worker-1"), "a record reached the logs");
  assert.ok(logs.some((l) => l.call === "sync" && l.bridge === b.bridgeId && (l.counts as { records: number }).records === 14));
});

test("repeated sync changes nothing", async () => {
  const b = await newBridge("Repeat");
  await call("hello", b.token, hello0());
  const first = await call("sync", b.token, sync0());
  assert.equal(first.status, 200);
  const before_ = await copyOf(b.bridgeId);
  const second = await call("sync", b.token, sync0(), { now: new Date(NOW.getTime() + 30_000) });
  assert.equal(second.status, 200);
  assert.deepEqual({ ...second.body, clock: null }, { ...first.body, clock: null });
  assert.deepEqual(await copyOf(b.bridgeId), before_);
  const last = logs.at(-1) as { counts: { written: number; stored_events: number } };
  assert.deepEqual([last.counts.written, last.counts.stored_events], [0, 0]);

  // the rev decides: same rev with other data is not written, a new rev is
  const m = sync0();
  m.records = [m.records[0]];
  m.records[0].data = { ...m.records[0].data, slots_used: 2 };
  m.removed = [];
  m.events = [];
  await call("sync", b.token, m);
  assert.equal(((await owner.execute(sql`select slots_used from hosts where bridge_id = ${b.bridgeId}`)).rows[0] as { slots_used: number }).slots_used, 1);
  m.records[0].rev = "new-rev";
  await call("sync", b.token, m);
  assert.equal(((await owner.execute(sql`select slots_used from hosts where bridge_id = ${b.bridgeId}`)).rows[0] as { slots_used: number }).slots_used, 2);
});

test("failed record stores nothing", async () => {
  const b = await newBridge("Failing");
  await call("hello", b.token, hello0());
  const empty = await copyOf(b.bridgeId);

  // a record that does not fit its kind: the whole call is refused before anything is written
  const bad = sync0();
  const ti = bad.records.findIndex((r: { kind: string }) => r.kind === "ticket");
  bad.records[ti].data.state = 7; // ticket.state must be a string
  const r1 = await call("sync", b.token, bad);
  assert.equal(r1.status, 400);
  assert.equal(r1.body.refusal.code, "bad_request");
  assert.match(r1.body.refusal.reason, new RegExp(`records\\[${ti}\\]\\.data\\.state`));
  assert.deepEqual(await copyOf(b.bridgeId), empty);

  // one that fits the schema but not the database (ticket id past 32 bits), last in the call: earlier rows roll back
  const late = sync0();
  late.records.push({ kind: "ticket", key: "4294967296", rev: "x", as_of: "2026-12-16T10:00:00Z", data: { id: 4294967296, state: "ready" } });
  const r2 = await call("sync", b.token, late);
  assert.equal(r2.status, 400, JSON.stringify(r2.body));
  assert.match(r2.body.refusal.reason, /does not fit the copy/);
  assert.deepEqual(await copyOf(b.bridgeId), empty);

  // a record whose key does not name its data
  const odd = sync0();
  odd.records[0].key = "someone-else";
  assert.equal((await call("sync", b.token, odd)).status, 400);
  assert.deepEqual(await copyOf(b.bridgeId), empty);

  // and the good call afterwards stores everything
  assert.equal((await call("sync", b.token, sync0())).status, 200);
  assert.equal(await count("records", b.bridgeId), 14);
});

test("new epoch rebuilds the copy", async () => {
  const b = await newBridge("Epochs");
  await call("hello", b.token, hello0());
  await call("sync", b.token, sync0());
  assert.equal(await count("events", b.bridgeId), 2);

  const E2 = "01JFX9Z9ZK0000000000000000";
  const h = await call("hello", b.token, { ...hello0(), epoch: E2 });
  assert.equal(h.status, 200);
  assert.deepEqual(h.body.position, { events: 0, ticket_events: 0 });
  for (const t of schema.COPIED_TABLES) assert.equal(await count(t, b.bridgeId), 0, t);

  // refilled from the new epoch only; the same event ids count again in the new epoch
  const m = { ...sync0(), epoch: E2, records: [sync0().records[0]], removed: [], events: [sync0().events[0]] };
  const s = await call("sync", b.token, m);
  assert.deepEqual(s.body.position, { events: 1201, ticket_events: 0 });
  assert.equal(await count("records", b.bridgeId), 1);
  assert.equal(await count("hosts", b.bridgeId), 1);
  assert.equal(await count("tickets", b.bridgeId), 0);
  assert.equal(await count("events", b.bridgeId), 1);

  // a sync that names another epoch without a hello rebuilds too
  const E3 = "01JFXAAAAK0000000000000000";
  await call("sync", b.token, { ...m, epoch: E3, records: [], events: [] });
  assert.equal(await count("records", b.bridgeId), 0);
});

test("oversized unpacked body refused", async () => {
  const b = await newBridge("Big");
  await call("hello", b.token, hello0());
  const pad = (n: number) => ({ ...sync0(), records: [], removed: [], events: [], padding: " ".repeat(n) });

  const plain = await call("sync", b.token, null, { raw: Buffer.from(JSON.stringify(pad(1_048_576))) });
  assert.equal(plain.status, 413);
  assert.equal(plain.body.refusal.code, "too_large");

  const packed = gzipSync(Buffer.from(JSON.stringify(pad(1_048_576))));
  assert.ok(packed.length < 20_000);
  const bomb = await call("sync", b.token, null, { raw: packed, headers: { "content-encoding": "gzip" } });
  assert.equal(bomb.status, 413);

  // just under the limit, packed: accepted
  const ok = gzipSync(Buffer.from(JSON.stringify(pad(1_000_000))));
  assert.equal((await call("sync", b.token, null, { raw: ok, headers: { "content-encoding": "gzip" } })).status, 200);

  // too many records or events
  const rec = sync0().records[0];
  const many = { ...sync0(), records: Array.from({ length: 501 }, (_, i) => ({ ...rec, key: `h${i}`, data: { ...rec.data, host: `h${i}` } })), removed: [], events: [] };
  assert.equal((await call("sync", b.token, many)).status, 413);
  const evs = { ...sync0(), records: [], removed: [], events: Array.from({ length: 501 }, (_, i) => ({ ...sync0().events[0], id: i + 1 })) };
  assert.equal((await call("sync", b.token, evs)).status, 413);
  assert.equal(await count("records", b.bridgeId), 0);
});

test("revoked token gets 401", async () => {
  const b = await newBridge("Revoked");
  assert.equal((await call("hello", b.token, hello0())).status, 200);
  assert.equal((await call("sync", b.token, sync0())).status, 200);
  assert.equal(await revokeToken(app, { orgId: DEFAULT_WORKSPACE_ID, id: b.tokenId }), true);
  const r = await call("sync", b.token, sync0());
  assert.equal(r.status, 401);
  assert.deepEqual([r.body.message, r.body.refusal.code], ["refusal", "unauthorized"]);
  // also: no token, a wrong shape, an unknown one
  for (const t of ["", "torca_h_" + "a".repeat(43), "torca_c_" + "a".repeat(43)]) assert.equal((await call("bye", t, golden("bye"))).status, 401);
});

test("second installation gets 409", async () => {
  const b = await newBridge("Installs");
  assert.equal((await call("hello", b.token, hello0())).status, 200);
  const r = await call("hello", b.token, { ...hello0(), installation: "other-install" });
  assert.equal(r.status, 409);
  assert.equal(r.body.refusal.code, "other_installation");
  // another instance of the same installation, while the first one is active
  const i = await call("hello", b.token, { ...hello0(), instance_id: "ci_OTHER" });
  assert.equal(i.status, 409);
  assert.equal(i.body.refusal.code, "other_instance");
  assert.equal((await call("sync", b.token, { ...sync0(), instance_id: "ci_OTHER" })).status, 409);
  // after bye, a new instance may start
  await call("bye", b.token, golden("bye"));
  assert.equal((await call("hello", b.token, { ...hello0(), instance_id: "ci_OTHER" })).status, 200);
});

test("rate limit gives 429", async () => {
  const b = await newBridge("Busy");
  const at = new Date("2026-12-16T10:05:10Z");
  assert.equal((await call("hello", b.token, hello0(), { now: at })).status, 200); // bye needs a bound token; hello counts too
  for (let i = 1; i < CALLS_PER_MINUTE; i++) assert.equal((await call("bye", b.token, golden("bye"), { now: at })).status, 200, `call ${i + 1}`);
  const r = await call("bye", b.token, golden("bye"), { now: at });
  assert.equal(r.status, 429);
  assert.equal(r.body.refusal.code, "rate_limited");
  assert.equal(r.body.refusal.retry_after_s, 50);
  assert.equal(r.headers.get("retry-after"), "50");
  // the next minute starts again
  assert.equal((await call("bye", b.token, golden("bye"), { now: new Date("2026-12-16T10:06:00Z") })).status, 200);
});

test("sync and bye need a hello first, from the same instance", async () => {
  const b = await newBridge("HelloFirst");
  // a token no hello has tied to an installation cannot sync or say bye, and stores nothing
  assert.equal((await call("sync", b.token, sync0())).status, 401);
  assert.equal((await call("bye", b.token, { schema: "torca.cloud/1", message: "bye", reason: "x", clock: NOW.toISOString() })).status, 401);
  assert.deepEqual(await copyOf(b.bridgeId), await copyOf("00000000-0000-0000-0000-000000000000"));
  // after hello, another instance id is refused; the one that said hello is accepted
  assert.equal((await call("hello", b.token, hello0())).status, 200);
  assert.equal((await call("sync", b.token, { ...sync0(), instance_id: "someone-else" })).status, 409);
  assert.equal((await call("sync", b.token, sync0())).status, 200);
  // after bye, the next sync needs a new hello
  assert.equal((await call("bye", b.token, { schema: "torca.cloud/1", message: "bye", reason: "x", clock: NOW.toISOString() })).status, 200);
  assert.equal((await call("sync", b.token, sync0())).status, 409);
});

test("other protocol majors get 426, bad messages 400", async () => {
  const b = await newBridge("Versions");
  const r = await call("hello", b.token, { ...hello0(), schema: "torca.cloud/2", protocols: ["torca.cloud/2"] });
  assert.equal(r.status, 426);
  assert.deepEqual(r.body.refusal.protocols, ["torca.cloud/1"]);
  assert.equal((await call("hello", b.token, { ...hello0(), protocols: ["torca.cloud/9"] })).status, 426);
  assert.equal((await call("sync", b.token, hello0())).status, 400); // a hello on the sync path
  assert.equal((await call("hello", b.token, null, { raw: Buffer.from("{nope") })).status, 400);
});

test("the workspace's push interval: saved by the app role, checked, named in every answer", async () => {
  // bad input is refused and changes nothing
  await assert.rejects(saveSettings(app, DEFAULT_WORKSPACE_ID, { pushIntervalS: 5 }), SettingsInputError);
  await assert.rejects(saveSettings(app, DEFAULT_WORKSPACE_ID, { pushIntervalS: 90.5 }), SettingsInputError);
  await assert.rejects(saveSettings(app, DEFAULT_WORKSPACE_ID, { somethingElse: 60 }), SettingsInputError);
  // a stored value out of range (a hand edit) falls back to the default
  assert.equal(parseSettings({ pushIntervalS: 999_999 }).pushIntervalS, 30);
  assert.deepEqual(pushRules({ pushIntervalS: 900 }), { intervalS: 900, every: "every 15 min", staleS: 1860, takeoverS: 960 });

  assert.equal((await saveSettings(app, DEFAULT_WORKSPACE_ID, { pushIntervalS: 900 })).pushIntervalS, 900);
  try {
    const b = await newBridge("Slow");
    const h = await call("hello", b.token, hello0());
    assert.equal(h.status, 200, JSON.stringify(h.body));
    assert.deepEqual(h.body.intervals, { watched_s: 900, working_s: 900, idle_s: 900 });
    const s = await call("sync", b.token, sync0());
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.next_interval_s, 900);
    // another instance waits one interval and a minute (960 s) after the last push, not the default 90 s
    const other = { ...hello0(), instance_id: "another-instance" };
    assert.equal((await call("hello", b.token, other, { now: new Date(NOW.getTime() + 600_000) })).status, 409);
    assert.equal((await call("hello", b.token, other, { now: new Date(NOW.getTime() + 1_000_000) })).status, 200);
  } finally {
    await owner.update(schema.workspaces).set({ settings: {} }).where(eq(schema.workspaces.id, DEFAULT_WORKSPACE_ID));
  }
});
