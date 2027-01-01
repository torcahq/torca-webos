/**
 * Acceptance tests of R3-ONE-TOKENS (workspace and Bridge token page) against a real Postgres: `TEST_DATABASE_URL`
 * (a throwaway database; its public schema is dropped and rebuilt). The Bridge actions run exactly as the Server
 * Actions run them (src/server/bridges.ts bridgeActions), with the caller passed in.
 * Run: `npm run test:db`.
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { bridgeActions, bridgeTokens, listBridges, RefusedError, type Who } from "../../src/server/bridges.ts";
import { bindInstallation, InstallationConflictError, isTokenShape, verifyToken } from "../../src/server/tokens.ts";

const { bridges, connectionTokens, DEFAULT_WORKSPACE_ID, tickets, workspaces } = schema;

const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database; see PR_DESCRIPTION.md)");
process.env.TOKEN_HMAC_KEY ??= "torca_hk_" + "t".repeat(43);

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 2 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;

const FIRST_BRIDGE = "00000000-0000-4000-8000-000000000001";
const ORG_A = DEFAULT_WORKSPACE_ID;
const ORG_B = "other";
const admin = (workspaceId: string | null, extra: Partial<Who> = {}): Who => ({ userId: "user_admin", workspaceId, role: "admin", ...extra });
const as = (w: Who) => bridgeActions({ who: async () => w, db: () => app });

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: new URL("../../db/migrations", import.meta.url).pathname });
  app = open(URL_);
  ingest = open(URL_);
  const now = new Date();
  await owner.insert(workspaces).values({ id: ORG_B, name: "Other" });
  await owner.insert(bridges).values({ id: FIRST_BRIDGE, orgId: DEFAULT_WORKSPACE_ID, name: "First" });
  await owner.insert(tickets).values({ orgId: DEFAULT_WORKSPACE_ID, bridgeId: FIRST_BRIDGE, id: 7, state: "ready", title: "Legacy ticket", project: "acme", createdAt: now, updatedAt: now, seenAt: now });
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

/** Runs `f` while recording everything written to the console, stdout and stderr. */
async function captured<T>(f: () => Promise<T>): Promise<{ value: T; out: string }> {
  const chunks: string[] = [];
  const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
  const writes = { out: process.stdout.write, err: process.stderr.write };
  // record, and still pass everything through (the test reporter writes here too)
  const grab =
    (orig: (...a: unknown[]) => void) =>
    (...a: unknown[]) => {
      chunks.push(a.map((x) => (typeof x === "string" ? x : (JSON.stringify(x) ?? String(x)))).join(" "));
      orig(...a);
    };
  Object.assign(console, { log: grab(keep.log), info: grab(keep.info), warn: grab(keep.warn), error: grab(keep.error), debug: grab(keep.debug) });
  const tee = (stream: NodeJS.WriteStream, orig: typeof process.stdout.write) =>
    ((c: unknown, ...rest: unknown[]) => {
      chunks.push(String(c));
      return (orig as (...a: unknown[]) => boolean).call(stream, c, ...rest);
    }) as typeof process.stdout.write;
  process.stdout.write = tee(process.stdout, writes.out);
  process.stderr.write = tee(process.stderr, writes.err);
  try {
    return { value: await f(), out: chunks.join("\n") };
  } finally {
    Object.assign(console, keep);
    process.stdout.write = writes.out;
    process.stderr.write = writes.err;
  }
}

test("token appears in one answer and never in logs", async () => {
  const acts = as(admin(ORG_A));
  const { value, out } = await captured(async () => {
    const br = await acts.addBridge("Bridge log");
    const shown = await acts.createToken(br.id);
    // what any later read returns: the list, the Bridge page, the database
    const later = JSON.stringify([await listBridges(app, DEFAULT_WORKSPACE_ID), await bridgeTokens(app, DEFAULT_WORKSPACE_ID, br.id), await owner.select().from(connectionTokens)]);
    const second = await acts.replaceToken(br.id);
    // a failing call logs nothing about the token either
    await assert.rejects(() => acts.createToken("not-a-bridge"));
    return { shown, later, second };
  });
  const { shown, later, second } = value;
  assert.ok(isTokenShape(shown.token), "the answer carries the clear token");
  assert.equal(shown.prefix, shown.token.slice(0, 12));
  assert.ok(!later.includes(shown.token), "no later read returns the token");
  assert.ok(later.includes(shown.prefix), "only its prefix is shown again");
  assert.ok(!out.includes(shown.token) && !out.includes(shown.token.slice(12)), "the token was never logged");
  assert.ok(!out.includes(second.token.slice(12)), "nor the replacement");
  assert.notEqual(second.token, shown.token);
});

test("revoked token fails on next call", async () => {
  const acts = as(admin(ORG_A));
  const br = await acts.addBridge("Bridge revoke");
  const shown = await acts.createToken(br.id);
  const v = await verifyToken(ingest, shown.token);
  assert.equal(v.ok, true);
  assert.deepEqual(await acts.revoke(br.id), { revoked: 1 });
  assert.deepEqual(await verifyToken(ingest, shown.token), { ok: false, reason: "revoked" });
  const [view] = (await listBridges(app, DEFAULT_WORKSPACE_ID)).filter((b) => b.id === br.id);
  assert.equal(view.tokenPrefix, null, "the list shows no live token");
  assert.equal(view.liveTokens, 0);
  // replacing ends the old token within 24 h; revoking ends every live one at once
  const t1 = await acts.createToken(br.id);
  const t2 = await acts.replaceToken(br.id);
  assert.deepEqual(await acts.revoke(br.id), { revoked: 2 });
  for (const t of [t1, t2]) assert.equal((await verifyToken(ingest, t.token)).ok, false);
});

test("second installation gets 409", async () => {
  const acts = as(admin(ORG_A));
  const br = await acts.addBridge("Bridge install");
  const shown = await acts.createToken(br.id);
  const v = await verifyToken(ingest, shown.token);
  assert.ok(v.ok);
  await bindInstallation(ingest, v.id, "installation-1");
  await bindInstallation(ingest, v.id, "installation-1"); // the same one again is fine
  await assert.rejects(
    () => bindInstallation(ingest, v.id, "installation-2"),
    (e: unknown) => e instanceof InstallationConflictError && e.status === 409,
  );
  const [view] = (await listBridges(app, DEFAULT_WORKSPACE_ID)).filter((b) => b.id === br.id);
  assert.equal(view.tokenUnused, false);
  assert.ok(view.lastUsedAt);
});

test("non-admin cannot create", async () => {
  const before = (await owner.select({ n: sql<number>`count(*)::int` }).from(connectionTokens))[0].n;
  const [bridge] = await listBridges(app, DEFAULT_WORKSPACE_ID);
  const cases: [string, Who, RefusedError["why"]][] = [
    ["member", admin(ORG_A, { role: "member" }), "not-admin"],
    ["no role", admin(ORG_A, { role: null }), "not-admin"],
    ["signed out", { userId: null, workspaceId: null, role: null }, "signed-out"],
    ["no workspace", admin(null), "signed-out"],
  ];
  for (const [what, who, why] of cases) {
    const acts = as(who);
    const refused = (e: unknown) => e instanceof RefusedError && e.why === why;
    await assert.rejects(() => acts.createToken(bridge.id), refused, `${what}: create`);
    await assert.rejects(() => acts.replaceToken(bridge.id), refused, `${what}: replace`);
    await assert.rejects(() => acts.revoke(bridge.id), refused, `${what}: revoke`);
    await assert.rejects(() => acts.addBridge("Sneaky"), refused, `${what}: add`);
  }
  const afterN = (await owner.select({ n: sql<number>`count(*)::int` }).from(connectionTokens))[0].n;
  assert.equal(afterN, before, "no token was made");
  assert.equal((await listBridges(app, DEFAULT_WORKSPACE_ID)).some((b) => b.name === "Sneaky"), false);
});

test("rename keeps the token and the data; delete needs no live token, and the name once data came", async () => {
  const acts = as(admin(ORG_A));
  const br = await acts.addBridge("Old name");
  await acts.addBridge("Taken");
  assert.deepEqual(await acts.rename(br.id, "  New name "), { id: br.id, name: "New name" });
  await assert.rejects(() => acts.rename(br.id, "Taken"), /already a Bridge/);
  await assert.rejects(() => acts.rename(br.id, "<b>"), /A name of 1 to 48/);

  const { token } = await acts.createToken(br.id);
  await assert.rejects(() => acts.remove(br.id), /still has a live token/);
  await acts.rename(br.id, "Newer");
  assert.equal((await verifyToken(ingest, token)).ok, true, "a rename keeps the token");
  await acts.revoke(br.id);

  const now = new Date();
  await owner.insert(tickets).values({ orgId: DEFAULT_WORKSPACE_ID, bridgeId: br.id, id: 70, state: "ready", title: "Its ticket", project: "web", createdAt: now, updatedAt: now, seenAt: now });
  await owner.update(schema.bridges).set({ lastSeenAt: now }).where(eq(schema.bridges.id, br.id));
  await assert.rejects(() => acts.remove(br.id), /Type the name/);
  await assert.rejects(() => acts.remove(br.id, "New name"), /Type the name/);

  // another organization's admin, and a member of this one, cannot
  for (const w of [admin(ORG_B), admin(ORG_A, { role: "member" })]) {
    await assert.rejects(() => as(w).remove(br.id, "Newer"));
    await assert.rejects(() => as(w).rename(br.id, "Mine"));
  }
  const rest = async () => (await owner.select({ id: tickets.id }).from(tickets).where(eq(tickets.bridgeId, FIRST_BRIDGE))).length;
  const before = await rest();
  assert.deepEqual(await acts.remove(br.id, "Newer"), { deleted: br.id });
  assert.equal((await owner.select().from(tickets).where(eq(tickets.bridgeId, br.id))).length, 0);
  assert.equal((await owner.select().from(connectionTokens).where(eq(connectionTokens.bridgeId, br.id))).length, 0);
  assert.equal(await rest(), before, "another Bridge's tickets stay");
  assert.ok((await listBridges(app, DEFAULT_WORKSPACE_ID)).every((b) => b.id !== br.id));

  const never = await acts.addBridge("Never used");
  assert.deepEqual(await acts.remove(never.id), { deleted: never.id }, "one that never sent anything needs no typed name");
});
