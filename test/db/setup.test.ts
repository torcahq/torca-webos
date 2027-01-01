/**
 * Setup screen 4 against a real Postgres (`TEST_DATABASE_URL`, a throwaway database): the state of a Bridge (nothing, hello
 * only, data), the done key surviving a settings save, and who may ask.
 * Run: `npm run test:db`.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { RefusedError, type Who } from "../../src/server/bridges.ts";
import { readSettings, saveSettings } from "../../src/server/settings.ts";
import { bridgeProgress, isSetupDone, markSetupDone, SETUP_DONE_KEY, setupActions } from "../../src/server/setup.ts";

const { bridges, connectionTokens, DEFAULT_WORKSPACE_ID: ORG, hosts, tickets, users, workspaces } = schema;

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");

const pool = new pg.Pool({ connectionString: URL_, max: 2 });
const d = drizzle(pool, { schema });
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b2";
const who = (role: "admin" | "member" | null): Who => ({ userId: role ? "u1" : null, workspaceId: role ? ORG : null, role });
const as = (w: Who) => setupActions({ who: async () => w, db: () => d });
const raw = async () => (await d.select({ s: workspaces.settings }).from(workspaces).where(sql`id = ${ORG}`))[0].s;

before(async () => {
  await d.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(d, { migrationsFolder: new URL("../../db/migrations", import.meta.url).pathname });
  await d.insert(bridges).values([{ id: A, orgId: ORG, name: "A" }, { id: B, orgId: ORG, name: "B" }]);
});
after(() => pool.end());

test("a Bridge that never called: nothing", async () => {
  assert.deepEqual(await bridgeProgress(d, ORG, A), { state: "nothing", tickets: 0, machines: 0 });
});

test("a Bridge that said hello and sent nothing: hello", async () => {
  await d.update(bridges).set({ lastSeenAt: new Date(), connected: true }).where(sql`id = ${A}`);
  assert.deepEqual(await bridgeProgress(d, ORG, A), { state: "hello", tickets: 0, machines: 0 });
});

test("a Bridge that said bye before it sent anything: nothing again", async () => {
  await d.update(bridges).set({ connected: false }).where(sql`id = ${A}`);
  assert.equal((await bridgeProgress(d, ORG, A))?.state, "nothing");
  await d.update(bridges).set({ connected: true }).where(sql`id = ${A}`);
});

test("`torca web connect` says hello and bye at once: the used token counts, a newer unused one does not", async () => {
  await d.update(bridges).set({ connected: false }).where(sql`id = ${A}`);
  await d.insert(connectionTokens).values({ orgId: ORG, bridgeId: A, hmac: "h1", prefix: "p1", createdAt: new Date(Date.now() - 60_000), firstUsedAt: new Date() });
  assert.equal((await bridgeProgress(d, ORG, A))?.state, "hello");
  await d.insert(connectionTokens).values({ orgId: ORG, bridgeId: A, hmac: "h2", prefix: "p2" });
  assert.equal((await bridgeProgress(d, ORG, A))?.state, "nothing");
  await d.delete(connectionTokens);
  await d.update(bridges).set({ connected: true }).where(sql`id = ${A}`);
});

test("another Bridge's data, an unknown id and a bad id do not count", async () => {
  const now = new Date();
  await d.insert(tickets).values({ orgId: ORG, bridgeId: B, id: 1, state: "ready", title: "t", project: "p", createdAt: now, updatedAt: now, seenAt: now });
  assert.equal((await bridgeProgress(d, ORG, A))?.state, "hello");
  assert.equal(await bridgeProgress(d, ORG, "00000000-0000-4000-8000-00000000ffff"), null);
  assert.equal(await bridgeProgress(d, "other", A), null);
  assert.equal(await bridgeProgress(d, ORG, "nope"), null);
});

test("a ticket and a machine: data, with the counts", async () => {
  const now = new Date();
  await d.insert(tickets).values({ orgId: ORG, bridgeId: A, id: 1, state: "ready", title: "t", project: "p", createdAt: now, updatedAt: now, seenAt: now });
  await d.insert(hosts).values({ orgId: ORG, bridgeId: A, name: "m1", accepting: true, draining: false, slotsUsed: 0, slotsLimit: 1, stale: false, seenAt: now });
  assert.deepEqual(await bridgeProgress(d, ORG, A), { state: "data", tickets: 1, machines: 1 });
});

test("not done without the key, or without an account", async () => {
  assert.equal(await isSetupDone(d, ORG), false); // data, but no account
});

test("an account and a Bridge with data count as done", async () => {
  await d.insert(users).values({ id: "u1", name: "admin", email: "u1@users.invalid", emailVerified: false, role: "admin" } as typeof users.$inferInsert);
  assert.equal(await isSetupDone(d, ORG), true);
});

test("the done key survives a settings save and saving never resets it", async () => {
  await d.execute(sql`delete from tickets; delete from hosts`);
  assert.equal(await isSetupDone(d, ORG), false);
  await markSetupDone(d, ORG);
  assert.equal(await isSetupDone(d, ORG), true);
  await saveSettings(d, ORG, { pushIntervalS: 60 });
  assert.equal((await raw())[SETUP_DONE_KEY], true);
  assert.equal((await readSettings(d, ORG)).pushIntervalS, 60);
  await markSetupDone(d, ORG); // and marking done keeps the other settings
  assert.equal((await readSettings(d, ORG)).pushIntervalS, 60);
});

test("data arriving through the check sets the key; a check without data does not", async () => {
  await d.update(workspaces).set({ settings: {} }).where(sql`id = ${ORG}`);
  assert.equal((await as(who("admin")).check(A))?.state, "hello");
  assert.equal((await raw())[SETUP_DONE_KEY], undefined);
  const now = new Date();
  await d.insert(tickets).values({ orgId: ORG, bridgeId: A, id: 2, state: "ready", title: "t", project: "p", createdAt: now, updatedAt: now, seenAt: now });
  assert.equal((await as(who("admin")).check(A))?.state, "data");
  assert.equal((await raw())[SETUP_DONE_KEY], true);
});

test("finish sets the key", async () => {
  await d.update(workspaces).set({ settings: {} }).where(sql`id = ${ORG}`);
  await as(who("admin")).finish();
  assert.equal((await raw())[SETUP_DONE_KEY], true);
});

test("a visitor and a member are refused, and nothing is written", async () => {
  await d.update(workspaces).set({ settings: {} }).where(sql`id = ${ORG}`);
  for (const w of [who(null), who("member")]) {
    await assert.rejects(as(w).check(A), RefusedError);
    await assert.rejects(as(w).finish(), RefusedError);
  }
  assert.deepEqual(await raw(), {});
});
