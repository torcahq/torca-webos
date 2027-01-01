/**
 * Acceptance tests of R3-INGLOGS (live run logs and watching) against a real Postgres: `TEST_DATABASE_URL` (a
 * throwaway database; its public schema is dropped and rebuilt). Connector calls go through handle() with the pool of
 * the role torca_ingest, as the route handlers make them; the log reads (which register watches) go through
 * readRunLog() with the pool of the role torca_app, as the app route makes them.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { workspace } from "../../src/db/workspace.ts";
import { handle } from "../../src/ingest/handle.ts";
import { check, type Call } from "../../src/ingest/protocol.ts";
import { readRunLog } from "../../src/server/run-log.ts";
import { createToken } from "../../src/server/tokens.ts";

const { bridges, ingestState, logChunks, logWatches, DEFAULT_WORKSPACE_ID } = schema;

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
const at = (s: number) => new Date(NOW.getTime() + s * 1000);
const logs: Record<string, unknown>[] = [];

async function call(c: Call, token: string, body: unknown, now = NOW) {
  const req = new Request(`http://localhost/connect/v1/${c}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handle(c, req, { db: ingest, now: () => now, log: (l) => logs.push(l) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

/**
 * A Bridge that said hello and sent the golden sync, its run renamed `<name>-r1` (real job keys name their
 * installation, so two Bridges of one workspace never share one), or a sync without records.
 */
async function connected(name: string, o: { withRun?: boolean; share?: string[] } = {}) {
  const [b] = await app.insert(bridges).values({ orgId: DEFAULT_WORKSPACE_ID, name }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.id, now: new Date(NOW.getTime() - 60_000) });
  const h = golden("hello");
  if (o.share) h.policy.share = o.share;
  assert.equal((await call("hello", t.token, h)).status, 200);
  const s = golden("sync");
  const run = `${name.toLowerCase().replace(/\W+/g, "-")}-r1`;
  for (const r of s.records) if (r.kind === "run") [r.key, r.data.job_key] = [run, run];
  if (o.withRun === false) s.records = [];
  assert.equal((await call("sync", t.token, s)).status, 200);
  return { bridgeId: b.id, token: t.token, epoch: s.epoch as string, instance: s.instance_id as string, run };
}

type B = { epoch: string; instance: string; run: string };
const chunk = (b: B, offset: number, lines: string[], more: Record<string, unknown> = {}) => ({
  schema: "torca.cloud/1", message: "logs", epoch: b.epoch, run_id: b.run, offset, lines, clock: NOW.toISOString(), ...more,
});
const syncOf = (b: { epoch: string; instance: string }) => ({ schema: "torca.cloud/1", message: "sync", epoch: b.epoch, instance_id: b.instance, clock: NOW.toISOString() });
/** the page polls the log, as GET /api/app/v1/runs/<key>/log does */
const read = (b: B, now: Date, afterN?: number) => readRunLog(workspace(DEFAULT_WORKSPACE_ID, app as any), b.run, afterN, now);
const texts = (r: { lines: { n: number; text: string }[] }) => r.lines.map((l) => `${l.n}:${l.text}`);

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("watch ends when the page is gone", async () => {
  const b = await connected("Watch");
  // nobody looks: no topic, and a (non-tail) chunk is answered with stop
  let s = await call("sync", b.token, syncOf(b), at(1));
  assert.deepEqual(s.body.topics, []);
  let l = await call("logs", b.token, chunk(b, 0, ["one"]), at(1));
  assert.equal(l.status, 200, JSON.stringify(l.body));
  assert.equal(check({ $ref: "#/$defs/LogsAnswer" }, l.body), null);
  assert.deepEqual([l.body.stop, l.body.next_offset], [true, null]);

  // the chunk is kept all the same; the page opens the log: the watch lives 30 s and names the run as a topic
  const first = await read(b, at(2));
  assert.deepEqual([first?.state, first?.held], ["live", 1]);
  s = await call("sync", b.token, syncOf(b), at(10));
  assert.equal(check({ $ref: "#/$defs/SyncAnswer" }, s.body), null);
  assert.deepEqual(s.body.topics, [{ name: `log:${b.run}`, since: null, args: {} }]);
  l = await call("logs", b.token, chunk(b, 1, ["two"]), at(10));
  assert.deepEqual([l.body.stop, l.body.next_offset], [false, 2]);

  // a poll renews it
  await read(b, at(25));
  s = await call("sync", b.token, syncOf(b), at(50));
  assert.equal(s.body.topics.length, 1, "renewed at 25 s, alive until 55 s");

  // the page is gone (no poll after 25 s): 30 s later the topic is gone and the connector is told to stop
  s = await call("sync", b.token, syncOf(b), at(56));
  assert.deepEqual(s.body.topics, []);
  assert.equal(s.body.next_interval_s, 30);
  l = await call("logs", b.token, chunk(b, 2, ["three"]), at(56));
  assert.deepEqual([l.body.stop, l.body.next_offset], [true, null]);
  // the last lines of a failed run are sent once without a watch and still taken
  l = await call("logs", b.token, chunk(b, 3, ["four"], { tail: true, end: true }), at(56));
  assert.deepEqual([l.body.stop, l.body.next_offset], [false, 4]);
  const done = await read(b, at(57));
  assert.deepEqual(texts(done!), ["0:one", "1:two", "2:three", "3:four"]);
  assert.equal(done?.state, "ended");
  // an ended log is not watched again
  const [w] = await owner.select().from(logWatches).where(eq(logWatches.bridgeId, b.bridgeId));
  assert.ok(w.expiresAt.getTime() <= at(55).getTime());
});

test("chunks in wrong order read correctly", async () => {
  const b = await connected("Order");
  await read(b, NOW); // watched, so no stop
  let l = await call("logs", b.token, chunk(b, 4, ["e", "f"]));
  assert.deepEqual([l.body.stop, l.body.next_offset], [false, 0], "lines 0–3 are still missing");
  let r = await read(b, NOW, 0);
  assert.deepEqual([r?.held, r?.lines, r?.next], [0, [], 0], "nothing contiguous yet");

  l = await call("logs", b.token, chunk(b, 2, ["c", "d"]));
  assert.equal(l.body.next_offset, 0);
  l = await call("logs", b.token, chunk(b, 0, ["a", "b"]));
  assert.equal(l.body.next_offset, 6, "0–5 now contiguous");

  r = await read(b, NOW);
  assert.deepEqual(texts(r!), ["0:a", "1:b", "2:c", "3:d", "4:e", "5:f"]);
  assert.deepEqual([r?.held, r?.next, r?.end], [6, 6, false]);
  r = await read(b, NOW, 3);
  assert.deepEqual(texts(r!), ["3:d", "4:e", "5:f"]);
  r = await read(b, NOW, 6);
  assert.deepEqual([r?.lines, r?.next], [[], 6]);

  // a chunk past a gap is not shown until the gap is filled
  l = await call("logs", b.token, chunk(b, 8, ["i", "j"], { end: true }));
  assert.equal(l.body.next_offset, 6);
  r = await read(b, NOW, 6);
  assert.deepEqual([r?.lines, r?.end], [[], false]);
  l = await call("logs", b.token, chunk(b, 6, ["g", "h"]));
  assert.equal(l.body.next_offset, 10);
  r = await read(b, NOW, 6);
  assert.deepEqual(texts(r!), ["6:g", "7:h", "8:i", "9:j"]);
  assert.deepEqual([r?.end, r?.state, r?.next], [true, "ended", 10]);
});

test("chunk of a run of another bridge is refused", async () => {
  const owner_ = await connected("Owner of the run");
  const other = await connected("Other", { withRun: false });
  const l = await call("logs", other.token, chunk({ ...other, run: owner_.run }, 0, ["not mine"]));
  assert.equal(l.status, 503, JSON.stringify(l.body));
  assert.equal(l.body.message, "refusal");
  assert.equal(l.body.refusal.code, "unavailable");
  const n = await owner.select().from(logChunks).where(eq(logChunks.bridgeId, other.bridgeId));
  assert.equal(n.length, 0);
});

test("repeat chunk is ignored", async () => {
  const b = await connected("Repeat");
  await read(b, NOW);
  const first = await call("logs", b.token, chunk(b, 0, ["secret line one", "secret line two"]));
  const again = await call("logs", b.token, chunk(b, 0, ["other", "text", "here"]));
  assert.deepEqual([first.status, again.status], [200, 200]);
  assert.deepEqual([first.body.next_offset, again.body.next_offset], [2, 2]);
  const rows = await owner.select().from(logChunks).where(and(eq(logChunks.bridgeId, b.bridgeId), eq(logChunks.jobKey, b.run)));
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].lines, ["secret line one", "secret line two"]);
  // the server log names counts, never a line or a token
  const text = JSON.stringify(logs);
  assert.ok(!text.includes("secret line") && !text.includes(b.token), text);
});

test("the connector's empty offset question does not hide the first lines", async () => {
  const b = await connected("Probe");
  await read(b, NOW);
  const ask = await call("logs", b.token, chunk(b, 0, []));
  assert.deepEqual([ask.status, ask.body.next_offset, ask.body.stop], [200, 0, false]);
  const sent = await call("logs", b.token, chunk(b, 0, ["one", "two"], { end: true }));
  assert.equal(sent.body.next_offset, 2);
  assert.deepEqual(texts((await read(b, NOW))!), ["0:one", "1:two"]);
});

test("watched bridge gets a 3 s interval", async () => {
  const b = await connected("Interval");
  let s = await call("sync", b.token, syncOf(b));
  assert.equal(s.body.next_interval_s, 30);
  let h = await call("hello", b.token, golden("hello"));
  assert.deepEqual([h.body.next_interval_s, h.body.intervals.watched_s, h.body.topics], [30, 30, []]);

  await read(b, NOW);
  s = await call("sync", b.token, syncOf(b), at(1));
  assert.equal(s.body.next_interval_s, 3);
  h = await call("hello", b.token, golden("hello"), at(2));
  assert.equal(check({ $ref: "#/$defs/HelloAnswer" }, h.body), null);
  assert.deepEqual([h.body.next_interval_s, h.body.intervals.watched_s, h.body.intervals.idle_s], [3, 3, 30]);
  assert.deepEqual(h.body.topics.map((t: any) => t.name), [`log:${b.run}`]);
});

test("a bridge that stops sharing logs: lines it sent before are not shown any more", async () => {
  const b = await connected("Withdrawn");
  await read(b, at(1));
  await call("logs", b.token, chunk(b, 0, ["one", "two"]), at(2));
  assert.equal((await read(b, at(3)))?.lines.length, 2);
  await ingest.update(ingestState).set({ share: ["tickets"] }).where(eq(ingestState.bridgeId, b.bridgeId));
  const r = await read(b, at(4));
  assert.deepEqual([r?.state, r?.held, r?.lines, r?.marks], ["not_shared", 0, [], []]);
});

test("a bridge that does not share logs gets no topic and the page says so", async () => {
  const b = await connected("Private", { share: ["tickets"] });
  const r = await read(b, NOW);
  assert.equal(r?.state, "not_shared");
  const s = await call("sync", b.token, syncOf(b), at(1));
  assert.deepEqual([s.body.topics, s.body.next_interval_s], [[], 30]);
});

