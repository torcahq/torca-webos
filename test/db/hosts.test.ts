/**
 * A worker's load and settings against a real Postgres: `TEST_DATABASE_URL` (a throwaway database; its public schema is
 * dropped and rebuilt). Ingest goes through handle() with the pool of the role torca_ingest; reads go through the same
 * function the Hosts screen and the API use (src/db/hosts.ts) with the pool of the role torca_app.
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
import { readHosts } from "../../src/db/hosts.ts";
import { workspace } from "../../src/db/workspace.ts";
import { handle } from "../../src/ingest/handle.ts";
import type { Call } from "../../src/ingest/protocol.ts";
import { hostWhy } from "../../src/live/host-load.ts";
import { createToken } from "../../src/server/tokens.ts";

const { bridges, workspaces, DEFAULT_WORKSPACE_ID } = schema;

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
async function newBridge(name: string, share?: string[]) {
  const [b] = await app.insert(bridges).values({ orgId: DEFAULT_WORKSPACE_ID, name }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.id, now: new Date(NOW.getTime() - 60_000) });
  const epoch = `epoch-${++n}`;
  const instance_id = `ci-${n}`;
  const h = await call("hello", t.token, { ...golden("hello"), epoch, instance_id, ...(share ? { policy: { ...golden("hello").policy, share } } : {}) });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { bridgeId: b.id, token: t.token, epoch, instance_id };
}

/** One sync with these host records (the golden call's other records removed). */
async function send(b: Awaited<ReturnType<typeof newBridge>>, hosts: Record<string, unknown>[], rev = "r1") {
  const records = hosts.map((h) => ({ kind: "host", key: String(h.host), rev: `${rev}-${h.host}`, as_of: AS_OF, data: { accepting: true, draining: false, slots_used: 1, slots_limit: 4, report_at: "2026-12-16T09:59:30Z", ...h } }));
  const s = await call("sync", b.token, { ...golden("sync"), epoch: b.epoch, instance_id: b.instance_id, records, removed: [], events: [], results: [] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
}

const SETTINGS = { limit: 8, slots_mode: "auto", busy_above_pct: 70, resume_below_pct: 60, min_free_disk_gb: 20, min_free_ram_gb: 4, start_step: 2, start_settle_s: 60, capabilities: ["claude"], allowed_repos: ["o/r"], from_file: ["limit", "allowed_repos"] };
const ws = () => workspace(DEFAULT_WORKSPACE_ID, app);
const byName = (rows: Awaited<ReturnType<typeof readHosts>>, bridgeId: string) => Object.fromEntries(rows.filter((r) => r.bridgeId === bridgeId).map((r) => [r.name, r]));

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("load and settings come from the host's own record; an older record has none", async () => {
  const b = await newBridge("Hosts A");
  await send(b, [
    { host: "new", slots_max: 8, cpu_pct: 31.5, mem_pct: 40, memory_free_gb: 9.5, memory_total_gb: 16, busy: true, busy_reason: "CPU 72 %", settings: SETTINGS },
    { host: "old" },
  ]);
  const h = byName(await readHosts(ws(), NOW), b.bridgeId);
  assert.deepEqual(h.new.load, { cpu_pct: 31.5, mem_pct: 40, memory_free_gb: 9.5, memory_total_gb: 16, busy: true, busy_reason: "CPU 72 %", slots_max: 8 });
  assert.deepEqual(h.new.settings, SETTINGS);
  assert.equal(hostWhy(h.new), "busy: CPU 72 %; 4 of 8 slots in effect (automatic slots)");
  assert.deepEqual(h.old.load, { cpu_pct: null, mem_pct: null, memory_free_gb: null, memory_total_gb: null, busy: null, busy_reason: null, slots_max: null });
  assert.equal(h.old.settings, null);
  assert.equal(hostWhy(h.old), null);
});

test("a new report replaces the numbers; settings that stop coming are absent again", async () => {
  const b = await newBridge("Hosts B");
  await send(b, [{ host: "w", cpu_pct: 10, settings: SETTINGS }], "r1");
  assert.equal(byName(await readHosts(ws(), NOW), b.bridgeId).w.settings?.limit, 8);
  await send(b, [{ host: "w", cpu_pct: 90 }], "r2");
  const w = byName(await readHosts(ws(), NOW), b.bridgeId).w;
  assert.equal(w.load.cpu_pct, 90);
  assert.equal(w.settings, null);
});

test("a host takes the record of its own Bridge when two Bridges have a worker of the same name", async () => {
  const a = await newBridge("Hosts same A");
  const c = await newBridge("Hosts same B");
  await send(a, [{ host: "shared-name", cpu_pct: 11, settings: { ...SETTINGS, limit: 3 } }]);
  await send(c, [{ host: "shared-name", cpu_pct: 77 }]);
  const rows = await readHosts(ws(), NOW);
  assert.equal(rows.filter((r) => r.name === "shared-name").length, 2, "one row per Bridge, not a product");
  assert.equal(byName(rows, a.bridgeId)["shared-name"].load.cpu_pct, 11);
  assert.equal(byName(rows, a.bridgeId)["shared-name"].settings?.limit, 3);
  assert.equal(byName(rows, c.bridgeId)["shared-name"].load.cpu_pct, 77);
  assert.equal(byName(rows, c.bridgeId)["shared-name"].settings, null, "B's worker does not borrow A's settings");
});

test("another workspace sees neither the hosts nor their load, and a foreign record is never joined", async () => {
  const a = await newBridge("Hosts tenant");
  await send(a, [{ host: "tenant-host", cpu_pct: 55, settings: SETTINGS }]);
  await owner.insert(workspaces).values({ id: "other-hosts", name: "Other" });
  const other = workspace("other-hosts", app);
  assert.deepEqual((await readHosts(other, NOW)).filter((r) => r.name === "tenant-host"), []);
  // the other workspace's own worker of the same name, with its own record
  const [fb] = await owner.insert(bridges).values({ orgId: "other-hosts", name: "Foreign" }).returning({ id: bridges.id });
  await owner.execute(sql`insert into hosts (org_id, bridge_id, name, accepting, draining, slots_used, slots_limit, stale, seen_at) values ('other-hosts', ${fb.id}, 'tenant-host', true, false, 0, 1, false, ${NOW})`);
  await owner.execute(sql`insert into records (org_id, bridge_id, kind, key, rev, as_of, data, seen_at) values ('other-hosts', ${fb.id}, 'host', 'tenant-host', 'r', ${NOW}, ${JSON.stringify({ host: "tenant-host", cpu_pct: 99, settings: { limit: 99 } })}::jsonb, ${NOW})`);
  const mine = (await readHosts(ws(), NOW)).filter((r) => r.name === "tenant-host");
  assert.deepEqual(mine.map((r) => [r.bridgeId, r.load.cpu_pct, r.settings?.limit]), [[a.bridgeId, 55, 8]], "only this workspace's worker, with its own numbers");
  const theirs = (await readHosts(other, NOW)).filter((r) => r.name === "tenant-host");
  assert.deepEqual(theirs.map((r) => [r.bridgeId, r.load.cpu_pct, r.settings?.limit]), [[fb.id, 99, 99]]);
});

test("what a worker sends is cleaned or dropped before it reaches the screen", async () => {
  const b = await newBridge("Hosts hostile");
  await send(b, [{ host: "evil", busy: true, busy_reason: "<img src=x onerror=alert(1)>\u202Eabc", settings: { ...SETTINGS, slots_mode: "auto\u202E<b>" } }]);
  const e = byName(await readHosts(ws(), NOW), b.bridgeId).evil;
  assert.equal(e.load.busy_reason, "<img src=x onerror=alert(1)> abc", "kept as text, direction mark gone");
  assert.equal(e.settings?.slots_mode, "auto <b>");
});

test("the host answer fits the v1 contract, with and without settings", async () => {
  const { HostList } = await import("../../src/api-schema/v1.ts");
  const fixture = JSON.parse(readFileSync(join(root, "src", "fixtures", "hosts.json"), "utf8"));
  assert.equal(HostList.safeParse(fixture).success, true);
  assert.ok(fixture.hosts.every((h: { bridge_id?: string }) => typeof h.bridge_id === "string"), "every worker names its Bridge");
  assert.deepEqual(fixture.hosts.map((h: { settings: unknown }) => h.settings === null), [false, true], "the fixture holds one worker with settings and one without");
  assert.equal(HostList.safeParse({ ...fixture, hosts: [{ ...fixture.hosts[0], cpu_pct: 120 }] }).success, false);
  assert.equal(HostList.safeParse({ ...fixture, hosts: [{ ...fixture.hosts[0], settings: undefined }] }).success, false, "settings is never left out");
});

test("offline is decided when the page is read, not when the copy was made", async () => {
  const b = await newBridge("Hosts clock");
  await send(b, [{ host: "quiet" }]); // report_at 09:59:30, copy as of 10:00:00
  const at = (s: number) => new Date(NOW.getTime() + s * 1000);
  const w = async (now: Date) => byName(await readHosts(ws(), now), b.bridgeId).quiet;
  // its report was at 09:59:30, so it is 35 s old at NOW
  assert.equal((await w(NOW)).stale, false);
  assert.equal((await w(at(76))).stale, false, "106 s since the report: the copy is late, the worker was fine at the last sync");
  const late = await w(at(121)); // no sync for more than 120 s: the Bridge is offline, so nothing is known of its workers
  assert.equal(late.stale, true);
  assert.equal(late.reportAgeS, 30, "the age when the copy was made is kept");
  assert.equal(late.ageNowS, 156);
  assert.equal(hostWhy(late), "offline: last report 2 min 36 s old");
});

test("a worker that went silent is offline while its Bridge keeps syncing", async () => {
  const b = await newBridge("Hosts silent");
  await send(b, [{ host: "gone" }, { host: "fine" }]);
  // later syncs do not carry the unchanged record of "gone"; only the sync time moves on
  await owner.execute(sql`update sync_state set synced_at = ${new Date(NOW.getTime() + 90_000).toISOString()} where bridge_id = ${b.bridgeId}`);
  await owner.execute(sql`update records set data = jsonb_set(data, '{report_at}', to_jsonb(${new Date(NOW.getTime() + 80_000).toISOString()}::text)) where bridge_id = ${b.bridgeId} and kind = 'host' and key = 'fine'`);
  const rows = byName(await readHosts(ws(), new Date(NOW.getTime() + 95_000)), b.bridgeId);
  assert.deepEqual([rows.gone.stale, rows.fine.stale], [true, false]);
});
