/**
 * Acceptance tests of R3-ONE-DB against a real Postgres: `TEST_DATABASE_URL` (a throwaway database; its public
 * schema is dropped and rebuilt, and the cluster gains the roles torca_app / torca_ingest). Run: `npm run test:db`.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { workspace } from "../../src/db/workspace.ts";
import { bindInstallation, createToken, InstallationConflictError, markUsed, revokeToken, tokenHmac, verifyToken } from "../../src/server/tokens.ts";

const { bridges, connectionTokens, DEFAULT_WORKSPACE_ID, runs, tickets } = schema;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database; see PR_DESCRIPTION.md)");
process.env.TOKEN_HMAC_KEY ??= "torca_hk_" + "k".repeat(43);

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
const OTHER_BRIDGE = "00000000-0000-4000-8000-0000000000b2";


before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
  await app.insert(bridges).values({ id: FIRST_BRIDGE, orgId: DEFAULT_WORKSPACE_ID, name: "Bridge 1" });
  await app.insert(bridges).values({ id: OTHER_BRIDGE, orgId: DEFAULT_WORKSPACE_ID, name: "Bridge 2" });
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("same ids in two bridges do not clash", async () => {
  const now = new Date();
  for (const [bridgeId, title] of [[FIRST_BRIDGE, "First seven"], [OTHER_BRIDGE, "Other seven"]] as const) {
    const own = { orgId: DEFAULT_WORKSPACE_ID, bridgeId };
    await ingest.insert(tickets).values({ ...own, id: 7, state: "ready", title, project: "acme", createdAt: now, updatedAt: now, seenAt: now })
      .onConflictDoUpdate({ target: [tickets.bridgeId, tickets.id], set: { title } });
    await ingest.insert(runs).values({ ...own, jobKey: "acme:t-7:r9", runId: `run-${title}`, ticketId: 7, state: "completed", seenAt: now })
      .onConflictDoNothing();
  }
  const ws = workspace(DEFAULT_WORKSPACE_ID, app);
  const seven = await ws.db.select().from(tickets).where(ws.of(tickets, eq(tickets.id, 7)));
  assert.equal(seven.length, 2);
  // a run joins the ticket of its own Bridge only
  const joined = await ws.db
    .select({ runId: runs.runId, title: tickets.title })
    .from(runs)
    .leftJoin(tickets, and(eq(tickets.id, runs.ticketId), ws.sameBridge(tickets, runs)))
    .where(ws.of(runs, eq(runs.jobKey, "acme:t-7:r9")));
  assert.deepEqual(joined.map((r) => `${r.runId}=${r.title}`).sort(), ["run-First seven=First seven", "run-Other seven=Other seven"]);
  // another workspace sees none of it
  const other = workspace("someone-else", app);
  assert.equal((await other.db.select().from(tickets).where(other.of(tickets))).length, 0);
  // a row must name a Bridge of its own workspace
  await assert.rejects(() =>
    ingest.insert(tickets).values({ orgId: "someone-else", bridgeId: OTHER_BRIDGE, id: 8, state: "ready", title: "x", project: "p", createdAt: now, updatedAt: now, seenAt: now }),
  );
});

test("token verify rejects revoked and wrong tokens", async () => {
  const base = { orgId: DEFAULT_WORKSPACE_ID, bridgeId: FIRST_BRIDGE };
  const t0 = new Date("2026-12-01T00:00:00Z");
  const a = await createToken(app, { ...base, now: t0 });
  assert.match(a.token, /^torca_c_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(await verifyToken(ingest, a.token, t0).then((v) => v.ok), true);

  // wrong tokens
  assert.deepEqual(await verifyToken(ingest, "nope"), { ok: false, reason: "shape" });
  assert.deepEqual(await verifyToken(ingest, a.token + "x"), { ok: false, reason: "shape" });
  const flipped = a.token.slice(0, -1) + (a.token.endsWith("A") ? "B" : "A");
  assert.deepEqual(await verifyToken(ingest, flipped, t0), { ok: false, reason: "unknown" });
  assert.deepEqual(await verifyToken(ingest, a.token.replace("torca_c_", "torca_h_")), { ok: false, reason: "shape" });

  // unused for 7 days
  assert.deepEqual(await verifyToken(ingest, a.token, new Date(t0.getTime() + 7 * 86_400_000)), { ok: false, reason: "unused" });
  // used once: no longer subject to the 7 days, bound to its installation
  await bindInstallation(ingest, a.id, "inst-A", t0);
  assert.equal((await verifyToken(ingest, a.token, new Date(t0.getTime() + 8 * 86_400_000))).ok, true);
  await bindInstallation(ingest, a.id, "inst-A", t0); // same installation again is fine
  await assert.rejects(() => bindInstallation(ingest, a.id, "inst-B", t0), (e) => e instanceof InstallationConflictError && e.status === 409);

  // a new token for the same Bridge: the old one ends after 24 h, or as soon as the new one is used
  const t1 = new Date(t0.getTime() + 86_400_000);
  const b = await createToken(app, { ...base, now: t1 });
  assert.equal((await verifyToken(ingest, a.token, t1)).ok, true);
  assert.deepEqual(await verifyToken(ingest, a.token, new Date(t1.getTime() + 86_400_000)), { ok: false, reason: "expired" });
  await markUsed(ingest, b.id, t1);
  assert.deepEqual(await verifyToken(ingest, a.token, t1), { ok: false, reason: "replaced" });
  assert.equal((await verifyToken(ingest, b.token, t1)).ok, true);

  // revoked: fails on the very next call
  assert.equal(await revokeToken(app, { orgId: DEFAULT_WORKSPACE_ID, id: b.id }), true);
  assert.deepEqual(await verifyToken(ingest, b.token, t1), { ok: false, reason: "revoked" });
  assert.equal(await revokeToken(app, { orgId: DEFAULT_WORKSPACE_ID, id: b.id }), false);
  // another workspace cannot revoke it
  const c = await createToken(app, { ...base });
  assert.equal(await revokeToken(app, { orgId: "someone-else", id: c.id }), false);
});

test("token is never stored in clear", async () => {
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: OTHER_BRIDGE });
  const secret = t.token.slice("torca_c_".length);
  const [row] = await owner.select().from(connectionTokens).where(eq(connectionTokens.id, t.id));
  assert.equal(row.hmac, tokenHmac(t.token));
  assert.equal(row.prefix, t.token.slice(0, 12));
  assert.equal(t.prefix, row.prefix);
  // nowhere in any table: not the token, not its random part, not a long piece of it
  const tables = await owner.execute<{ t: string }>(sql`select tablename as t from pg_tables where schemaname = 'public'`);
  for (const { t: name } of tables.rows) {
    const dump = await owner.execute<{ j: string }>(sql.raw(`select coalesce(string_agg(row_to_json(x)::text, ''), '') as j from "${name}" x`));
    const text = dump.rows[0].j;
    assert.ok(!text.includes(secret.slice(0, 16)) && !text.includes(secret.slice(-16)), `token found in ${name}`);
  }
});

test("the token hashing key must name itself (torca_hk_)", () => {
  const saved = process.env.TOKEN_HMAC_KEY;
  try {
    process.env.TOKEN_HMAC_KEY = "k".repeat(64);
    assert.throws(() => tokenHmac("torca_c_x"), /torca_hk_/);
    process.env.TOKEN_HMAC_KEY = "torca_hk_" + "k".repeat(43);
    assert.match(tokenHmac("torca_c_x"), /^[0-9a-f]{64}$/);
  } finally {
    process.env.TOKEN_HMAC_KEY = saved;
  }
});
