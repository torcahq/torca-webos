/**
 * The Overview's "Needs you" against a real Postgres (`TEST_DATABASE_URL`, a throwaway database: its public schema is
 * dropped and rebuilt). Reads go through the same function the screen uses (src/db/needs.ts) with the pool of the role
 * torca_app. Data: scripts/seed-paging.ts, made up. Checks the order (blocked first, then held, newest first), the paging
 * bounds, and that one workspace never sees another's tickets.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { seed } from "./seed-paging.ts";
import { needsPage } from "../../src/db/needs.ts";
import { PAGE_SIZES } from "../../src/db/needs-window.ts";
import * as schema from "../../src/db/schema.ts";
import { workspace, type Workspace } from "../../src/db/workspace.ts";

const { tickets, DEFAULT_WORKSPACE_ID } = schema;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
const BASE = "2026-11-01T12:00:00Z";
const ws = (): Workspace => workspace(DEFAULT_WORKSPACE_ID, app);
const other = (): Workspace => workspace("other", app);
const empty = (): Workspace => workspace("nobody", app);
let bridgeIds: string[] = [];
let otherIds: string[] = [];

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  // 2,500 tickets: about 227 blocked and 227 held, among others
  bridgeIds = await seed(owner as any, { org: DEFAULT_WORKSPACE_ID, tickets: 2500, groups: 10, events: 10, runs: 10, base: BASE }); // eslint-disable-line @typescript-eslint/no-explicit-any
  // another workspace with the same ids, times and titles: none of it may show in the default workspace, and back
  otherIds = await seed(owner as any, { org: "other", tickets: 300, groups: 5, events: 5, runs: 5, base: BASE }); // eslint-disable-line @typescript-eslint/no-explicit-any
  await owner.execute(sql`insert into workspaces (id, name) values ('nobody', 'nobody') on conflict (id) do nothing`);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

/** What the page order promises, worked out in JS from every needs-you ticket of one workspace (no paging involved; read with the app's own role, so the check is the same one the screen passes). */
async function expected(org: string, project?: string) {
  const rows = await app
    .select({ bridgeId: tickets.bridgeId, id: tickets.id, state: tickets.state, updatedAt: tickets.updatedAt, project: tickets.project })
    .from(tickets)
    .where(and(eq(tickets.orgId, org), inArray(tickets.state, ["blocked", "held"]), project ? eq(tickets.project, project) : undefined));
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort(
    (a, b) =>
      Number(b.state === "blocked") - Number(a.state === "blocked") || b.updatedAt.getTime() - a.updatedAt.getTime() || cmp(b.bridgeId, a.bridgeId) || b.id - a.id,
  );
}
const key = (t: { bridgeId: string; id: number }) => `${t.bridgeId}:${t.id}`;

/** Every page from 1 to the last, by one size. */
async function walk(w: Workspace, size: number, project?: string) {
  const first = await needsPage(w, { size, project });
  const pages = [first];
  for (let p = 2; p <= first.pages; p++) pages.push(await needsPage(w, { size, page: String(p), project }));
  return pages;
}

test("order: blocked first, then held; newest change first inside each; the pages add up to the whole list", async () => {
  const want = await expected(DEFAULT_WORKSPACE_ID);
  assert.ok(want.filter((t) => t.state === "blocked").length > 100 && want.filter((t) => t.state === "held").length > 100);
  for (const size of PAGE_SIZES) {
    const pages = await walk(ws(), size);
    const got = pages.flatMap((p) => p.rows);
    assert.deepEqual(got.map(key), want.map(key), `size ${size}: every ticket once, in order`);
    const states = got.map((t) => t.state);
    assert.equal(states.indexOf("held"), states.lastIndexOf("blocked") + 1, "no held ticket before a blocked one");
    for (const p of pages.slice(0, -1)) assert.equal(p.rows.length, size, "every page but the last is full");
    assert.ok(pages.at(-1)!.rows.length >= 1 && pages.at(-1)!.rows.length <= size);
  }
});

test("counts: both counts and the total come from the database, whatever the page", async () => {
  const want = await expected(DEFAULT_WORKSPACE_ID);
  const blocked = want.filter((t) => t.state === "blocked").length;
  const p = await needsPage(ws(), { size: 10, page: "3" });
  assert.equal(p.blocked, blocked);
  assert.equal(p.held, want.length - blocked);
  assert.equal(p.total, want.length);
  assert.equal(p.pages, Math.ceil(want.length / 10));
  assert.equal(p.page, 3);
  assert.equal(p.offset, 20);
});

test("bounds: a bad size is 10, a bad page is page 1, a page past the end is the last page", async () => {
  const want = await expected(DEFAULT_WORKSPACE_ID);
  const last = Math.ceil(want.length / 10);
  for (const size of [undefined, "", "7", "100", "1000", "-1", "10; drop table tickets", 7, NaN, {}]) {
    const p = await needsPage(ws(), { size });
    assert.equal(p.size, 10, `size ${String(size)}`);
    assert.ok(p.rows.length <= 10);
  }
  for (const page of [undefined, "", "0", "-4", "abc", "1.5", "1e3", "99999999999", NaN, {}]) assert.equal((await needsPage(ws(), { page })).page, 1, `page ${String(page)}`);
  for (const page of [String(last + 1), "999999", "1000000"]) {
    const p = await needsPage(ws(), { page, size: 10 });
    assert.equal(p.page, last, `page ${page}`);
    assert.deepEqual(p.rows.map(key), want.slice((last - 1) * 10).map(key), "the last page's own rows, not an empty page");
  }
  for (const size of PAGE_SIZES) assert.ok((await needsPage(ws(), { size, page: "1" })).rows.length <= 50);
});

test("project: only that project's tickets, counted and paged in the database", async () => {
  const want = await expected(DEFAULT_WORKSPACE_ID, "api");
  assert.ok(want.length > 0);
  const pages = await walk(ws(), 25, "api");
  assert.deepEqual(pages.flatMap((p) => p.rows.map(key)), want.map(key));
  assert.equal(pages[0].total, want.length);
  assert.ok(pages.flatMap((p) => p.rows).every((t) => t.project === "api"));
});

test("workspace: each workspace sees only its own tickets, in counts and in pages", async () => {
  const mine = new Set(bridgeIds);
  const theirs = new Set(otherIds);
  const a = await walk(ws(), 50);
  const b = await walk(other(), 50);
  assert.ok(a.flatMap((p) => p.rows).every((t) => mine.has(t.bridgeId)), "the default workspace never reads the other's tickets");
  assert.ok(b.flatMap((p) => p.rows).every((t) => theirs.has(t.bridgeId)), "the other workspace never reads the default's tickets");
  assert.deepEqual(a.flatMap((p) => p.rows.map(key)), (await expected(DEFAULT_WORKSPACE_ID)).map(key));
  assert.deepEqual(b.flatMap((p) => p.rows.map(key)), (await expected("other")).map(key));
  assert.equal(a[0].total + b[0].total, (await expected(DEFAULT_WORKSPACE_ID)).length + (await expected("other")).length);
  assert.notEqual(a[0].total, b[0].total);
});

test("workspace: a page number from another workspace's longer list is clamped inside the caller's own list", async () => {
  const big = (await needsPage(ws(), { size: 10 })).pages;
  const small = await needsPage(other(), { size: 10, page: String(big) });
  assert.ok(small.page <= small.pages && small.pages < big);
  assert.ok(small.rows.every((t) => new Set(otherIds).has(t.bridgeId)));
});

test("workspace: one with no tickets has nothing, and a page that does not exist still answers", async () => {
  const p = await needsPage(empty(), { page: "5", size: "50" });
  assert.deepEqual({ rows: p.rows, total: p.total, blocked: p.blocked, held: p.held, page: p.page, pages: p.pages, size: p.size }, { rows: [], total: 0, blocked: 0, held: 0, page: 1, pages: 1, size: 50 });
});
