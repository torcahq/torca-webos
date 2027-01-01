/**
 * The console (stories W3-W4) against a real Postgres: `TEST_DATABASE_URL` (a throwaway database; its public schema is
 * dropped and rebuilt). Line counts per chunk and their backfill, the log read that uses them, the console's isolation to
 * one ticket's runs. Reads use the pool of the role torca_app, as the app does.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read rows as loose JSON */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { pickRun, readTicketRuns } from "../../src/db/ticket-console.ts";
import { workspace } from "../../src/db/workspace.ts";
import { readRunLog } from "../../src/server/run-log.ts";
import { claimWatch } from "../../src/server/watch.ts";

const { bridges, logChunks, records, runs, tickets, workspaces, DEFAULT_WORKSPACE_ID } = schema;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return { pool, db: drizzle(pool, { schema }) };
};
const owner = open(URL_);
let app: ReturnType<typeof open>;

const NOW = new Date("2026-12-19T14:00:00Z");
const ws = (id = DEFAULT_WORKSPACE_ID) => workspace(id, app.db as any);

let seq = 0;
async function bridge(name: string, org = DEFAULT_WORKSPACE_ID, connected = true) {
  const [b] = await owner.db.insert(bridges).values({ orgId: org, name: `${name}-${++seq}`, connected, lastSeenAt: NOW }).returning({ id: bridges.id });
  await owner.db.insert(schema.ingestState).values({ orgId: org, bridgeId: b.id, epoch: "e", instanceId: "i", share: ["logs"], updatedAt: NOW });
  return b.id;
}
async function ticket(org: string, bridgeId: string, id: number, title = `Ticket ${id}`) {
  await owner.db.insert(tickets).values({ orgId: org, bridgeId, id, state: "running", title, project: "web", createdAt: NOW, updatedAt: NOW, seenAt: NOW });
}
async function run(org: string, bridgeId: string, jobKey: string, o: Partial<typeof runs.$inferInsert> & { record?: Record<string, unknown> } = {}) {
  const { record, ...cols } = o;
  await owner.db.insert(runs).values({ orgId: org, bridgeId, jobKey, runId: jobKey, state: "running", seenAt: NOW, started: NOW, ...cols });
  if (record) await owner.db.insert(records).values({ orgId: org, bridgeId, kind: "run", key: jobKey, rev: "r", asOf: NOW, data: { job_key: jobKey, ...record }, seenAt: NOW });
}
async function chunk(org: string, bridgeId: string, jobKey: string, offset: number, lines: string[], more: Partial<typeof logChunks.$inferInsert> = {}) {
  await owner.db.insert(logChunks).values({ orgId: org, bridgeId, jobKey, offset, lines, nLines: lines.length, receivedAt: NOW, ...more });
}

before(async () => {
  await owner.db.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner.db, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  await owner.db.insert(workspaces).values({ id: "other-ws", name: "Other" });
});
after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

/* ---------- W3: line counts ---------- */

test("the log read takes the stored count, and still reads rows the backfill has not reached", async () => {
  const b = await bridge("reader");
  await run(DEFAULT_WORKSPACE_ID, b, "rd-r1");
  await chunk(DEFAULT_WORKSPACE_ID, b, "rd-r1", 0, ["a", "b", "c"], { nLines: null }); // an old row: counted from its lines
  await chunk(DEFAULT_WORKSPACE_ID, b, "rd-r1", 3, ["d", "e"]);
  const r = await readRunLog(ws(), "rd-r1", undefined, NOW);
  assert.deepEqual([r?.held, r?.lines.map((l) => l.text).join("")], [5, "abcde"]);
  // the proof that the column is what is read: change it and the answer follows it, though the lines did not change
  await owner.db.update(logChunks).set({ nLines: 1 }).where(sql`${logChunks.jobKey} = 'rd-r1' and ${logChunks.offset} = 3`);
  const cut = await readRunLog(ws(), "rd-r1", undefined, NOW);
  assert.equal(cut?.held, 4, "held counts n_lines (3 + 1), not jsonb_array_length (3 + 2)");
});

test("a poll reads the line text of the chunks it needs, not of the whole log", async () => {
  const b = await bridge("poll");
  await run(DEFAULT_WORKSPACE_ID, b, "poll-r1");
  for (let i = 0; i < 40; i++) await chunk(DEFAULT_WORKSPACE_ID, b, "poll-r1", i * 5, Array.from({ length: 5 }, (_, k) => `l${i * 5 + k}`));
  // a reader that has everything up to line 195 asks for what follows
  const queries: { sql: string; params: unknown[] }[] = [];
  const spy = drizzle(app.pool, { schema, logger: { logQuery: (q, params) => void queries.push({ sql: q, params }) } });
  const r = await readRunLog(workspace(DEFAULT_WORKSPACE_ID, spy as any), "poll-r1", 195, NOW);
  assert.deepEqual(r?.lines.map((l) => l.n), [195, 196, 197, 198, 199]);
  const onChunks = queries.filter((q) => q.sql.includes('from "log_chunks"'));
  assert.equal(onChunks.length, 2);
  // only inside coalesce(n_lines, jsonb_array_length(lines)), whose second part is not evaluated for a counted row
  assert.ok(!/"lines"/.test(onChunks[0].sql.split(" from ")[0].replace(/jsonb_array_length\(("log_chunks"\.)?"lines"\)/g, "")), "the first read (which chunks, how many lines) selects no line text");
  assert.match(onChunks[1].sql, /"n_lines"/, "the second reads only chunks that overlap the lines asked for");
  assert.match(onChunks[1].sql, /"offset" </);
  assert.match(onChunks[1].sql, /"offset" >=/, "and from the first chunk that overlaps: both ends bound the index scan");
  assert.ok(onChunks[1].params.includes(195), "the lower bound is the overlapping chunk's offset, not line 0");
  // and the whole log is still reachable page by page
  const first = await readRunLog(ws(), "poll-r1", 0, NOW);
  assert.equal(first?.lines.length, 200);
  const tail = await readRunLog(ws(), "poll-r1", undefined, NOW);
  assert.equal(tail?.lines.length, 200, "no offset: the last 200 lines");
});

/* ---------- W4: the console of a ticket shows that ticket's runs only ---------- */

test("the ticket's console offers its own runs, newest first, and never another ticket's", async () => {
  const b = await bridge("iso");
  const org = DEFAULT_WORKSPACE_ID;
  await ticket(org, b, 126);
  await ticket(org, b, 127);
  const t = (m: number) => new Date(NOW.getTime() + m * 60_000);
  await run(org, b, "iso-126-r1", { ticketId: 126, started: t(0), state: "failed", record: { run_number: 1 } });
  await run(org, b, "iso-126-r2", { ticketId: 126, started: t(10), record: { run_number: 2 } });
  await run(org, b, "iso-127-r1", { ticketId: 127, started: t(20), record: { run_number: 1 } });
  await chunk(org, b, "iso-126-r1", 0, ["[agent] run one of 126"]);
  await chunk(org, b, "iso-126-r2", 0, ["[agent] run two of 126"]);
  await chunk(org, b, "iso-127-r1", 0, ["[agent] SECRET of 127"]);

  const list = await readTicketRuns(ws(), 126, b);
  assert.deepEqual(list.map((r) => [r.jobKey, r.number]), [["iso-126-r2", 2], ["iso-126-r1", 1]]);
  assert.ok(!list.some((r) => r.jobKey.includes("127")));
  assert.equal(pickRun(list, "iso-127-r1"), "iso-126-r2", "a key from another ticket chooses the newest run of this one");
  assert.equal(pickRun(list, "iso-126-r1"), "iso-126-r1");
  assert.equal(pickRun([], "x"), null);

  // the log read, asked as the ticket screen asks (scope = its ticket and Bridge)
  const own = await readRunLog(ws(), "iso-126-r2", undefined, NOW, { ticketId: 126, bridgeId: b });
  assert.deepEqual(own?.lines.map((l) => l.text), ["[agent] run two of 126"]);
  const other = await readRunLog(ws(), "iso-127-r1", undefined, NOW, { ticketId: 126, bridgeId: b });
  assert.equal(other, null, "another ticket's run is 'no such run': none of its lines are read");
  assert.equal(await readRunLog(ws(), "iso-126-r2", undefined, NOW, { ticketId: 127, bridgeId: b }), null);
  assert.equal(await readRunLog(ws(), "iso-126-r2", undefined, NOW, { ticketId: 126, bridgeId: await bridge("elsewhere") }), null, "another Bridge's run of the same key is not it");
  // and it did not register a watch for the refused read
  const w = await owner.pool.query(`select job_key from log_watches where bridge_id = $1 order by 1`, [b]);
  assert.deepEqual(w.rows.map((r) => r.job_key), ["iso-126-r2"]);
});

test("the same ticket number on two Bridges keeps the consoles apart", async () => {
  const org = DEFAULT_WORKSPACE_ID;
  const a = await bridge("twinA");
  const c = await bridge("twinB");
  for (const [br, tag] of [[a, "A"], [c, "B"]] as const) {
    await ticket(org, br, 300);
    await run(org, br, `twin-${tag}-r1`, { ticketId: 300, record: { run_number: 1 } });
    await chunk(org, br, `twin-${tag}-r1`, 0, [`from ${tag}`]);
  }
  assert.deepEqual((await readTicketRuns(ws(), 300, a)).map((r) => r.jobKey), ["twin-A-r1"]);
  assert.equal(await readRunLog(ws(), "twin-B-r1", undefined, NOW, { ticketId: 300, bridgeId: a }), null);
});

test("another workspace's run and log are not readable, with or without a scope", async () => {
  const b = await bridge("foreign", "other-ws");
  await run("other-ws", b, "foreign-r1", { ticketId: 1 });
  await chunk("other-ws", b, "foreign-r1", 0, ["theirs"]);
  assert.equal(await readRunLog(ws(), "foreign-r1", undefined, NOW), null);
  assert.equal(await readRunLog(ws(), "foreign-r1", undefined, NOW, { ticketId: 1, bridgeId: b }), null);
  assert.deepEqual(await readTicketRuns(ws(), 1, b), []);
  assert.equal((await readRunLog(ws("other-ws"), "foreign-r1", undefined, NOW))?.lines[0].text, "theirs");
});

/* ---------- console design: earlier lines, arrival times, live cap, Bridge not heard ---------- */

test("before=<n> reads the 5,000 held lines before n, so a long log loads backwards in reads of 5,000", async () => {
  const b = await bridge("before");
  await run(DEFAULT_WORKSPACE_ID, b, "before-r1");
  for (let i = 0; i < 12; i++) await chunk(DEFAULT_WORKSPACE_ID, b, "before-r1", i * 1000, Array.from({ length: 1000 }, (_, k) => `l${i * 1000 + k}`));
  const tail = await readRunLog(ws(), "before-r1", undefined, NOW);
  assert.deepEqual([tail?.lines[0].n, tail?.lines.length, tail?.first], [11_800, 200, 0]);
  const r = await readRunLog(ws(), "before-r1", undefined, NOW, {}, 11_800);
  assert.deepEqual([r?.lines[0].n, r?.lines.at(-1)?.n, r?.lines.length], [6800, 11_799, 5000]);
  const start = await readRunLog(ws(), "before-r1", undefined, NOW, {}, 3);
  assert.deepEqual(start?.lines.map((l) => l.n), [0, 1, 2]);
});

test("each answer says when its chunks reached the app; chunks sent long after the run ended carry no time", async () => {
  const b = await bridge("marks");
  const t = (s: number) => new Date(NOW.getTime() + s * 1000);
  await run(DEFAULT_WORKSPACE_ID, b, "marks-r1", { started: t(-600), durationS: 300, state: "done" });
  await chunk(DEFAULT_WORKSPACE_ID, b, "marks-r1", 0, ["a", "b"], { receivedAt: t(-590) });
  await chunk(DEFAULT_WORKSPACE_ID, b, "marks-r1", 2, ["c"], { receivedAt: t(-585) });
  await chunk(DEFAULT_WORKSPACE_ID, b, "marks-r1", 3, ["d"], { receivedAt: t(-10), end: true }); // 290 s after the end
  const r = await readRunLog(ws(), "marks-r1", 0, NOW);
  assert.deepEqual(r?.marks, [
    { n: 0, at: t(-590).toISOString() },
    { n: 2, at: t(-585).toISOString() },
    { n: 3, at: null },
  ]);
  const part = await readRunLog(ws(), "marks-r1", 1, NOW);
  assert.equal(part?.marks[0].n, 1, "a chunk that starts before the answer is marked at its first line in it");
});

test("a ninth live console of one Bridge is queued and does not renew a watch; the eight keep theirs", async () => {
  const b = await bridge("cap");
  for (let i = 0; i < 9; i++) {
    await run(DEFAULT_WORKSPACE_ID, b, `cap-r${i}`);
    await chunk(DEFAULT_WORKSPACE_ID, b, `cap-r${i}`, 0, ["x"]);
  }
  for (let i = 0; i < 8; i++) assert.equal((await readRunLog(ws(), `cap-r${i}`, undefined, NOW))?.state, "live");
  const ninth = await readRunLog(ws(), "cap-r8", undefined, NOW);
  assert.deepEqual([ninth?.state, ninth?.live, ninth?.lines.length], ["queued", false, 1], "queued, but its stored lines still show");
  const watched = await owner.pool.query(`select count(*)::int as n from log_watches where bridge_id = $1`, [b]);
  assert.equal(watched.rows[0].n, 8);
  assert.equal((await readRunLog(ws(), "cap-r3", undefined, NOW))?.state, "live", "a watched one renews");
  const later = new Date(NOW.getTime() + 31_000); // the eight expired: the ninth gets its turn
  await owner.db.update(bridges).set({ lastSeenAt: later }).where(sql`${bridges.id} = ${b}`);
  assert.equal((await readRunLog(ws(), "cap-r8", undefined, later))?.state, "live");
});

test("readers opening consoles at the same moment cannot pass the cap of 8 live per Bridge", async () => {
  const b = await bridge("race");
  const keys = Array.from({ length: 24 }, (_, i) => `race-r${i}`);
  for (const k of keys) {
    await run(DEFAULT_WORKSPACE_ID, b, k);
    await chunk(DEFAULT_WORKSPACE_ID, b, k, 0, ["x"]);
  }
  // a pool wide enough that the reads really run side by side, as separate requests do
  const wide = new pg.Pool({ connectionString: URL_, max: 24 });
  pools.push(wide);
  const wws = workspace(DEFAULT_WORKSPACE_ID, drizzle(wide, { schema }) as any);
  const got = await Promise.all(keys.map((k) => readRunLog(wws, k, undefined, NOW)));
  assert.equal(got.filter((r) => r?.state === "live").length, 8);
  assert.equal(got.filter((r) => r?.state === "queued").length, 16);
  const watched = await owner.pool.query(`select count(*)::int as n from log_watches where bridge_id = $1 and expires_at > $2`, [b, NOW]);
  assert.equal(watched.rows[0].n, 8, "the Bridge is asked for 8 logs, not more");
  // the check and the write at the same instant (the window the requests above only sometimes hit): still 8
  const b2 = await bridge("race2");
  const wdb = drizzle(wide, { schema }) as any;
  const claims = await Promise.all(keys.map((k) => claimWatch(wdb, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b2 }, k, NOW)));
  assert.equal(claims.filter(Boolean).length, 8);
  const watched2 = await owner.pool.query(`select count(*)::int as n from log_watches where bridge_id = $1 and expires_at > $2`, [b2, NOW]);
  assert.equal(watched2.rows[0].n, 8);
});

test("lines held but the Bridge silent for 30 s: not_heard, with the time it was heard", async () => {
  const b = await bridge("silent");
  await run(DEFAULT_WORKSPACE_ID, b, "silent-r1");
  await chunk(DEFAULT_WORKSPACE_ID, b, "silent-r1", 0, ["x"]);
  const later = new Date(NOW.getTime() + 6 * 60_000);
  const r = await readRunLog(ws(), "silent-r1", undefined, later);
  assert.deepEqual([r?.state, r?.heard_at], ["not_heard", NOW.toISOString()]);
  await run(DEFAULT_WORKSPACE_ID, b, "silent-r2");
  assert.equal((await readRunLog(ws(), "silent-r2", undefined, later))?.state, "waiting", "no line yet: waiting");
});
