/** The checks around the migration (scripts/database.ts, used by scripts/start.ts), against a real Postgres. Run: `npm run test:db`. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, after, before, test } from "node:test";

import pg from "pg";

import { migrateSafely } from "../../scripts/database.ts";

const root = join(import.meta.dirname, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
const FOLDER = join(root, "db", "migrations");
const c = new pg.Client({ connectionString: URL_ });
const dir = () => mkdtempSync(join(tmpdir(), "torca-start-"));
const reset = () => c.query("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;");
const keys = (d: string) => writeFileSync(join(d, "secrets.json"), "{}");
const go = async (d: string, extra: { folder?: string; env?: Record<string, string> } = {}) => {
  const said: string[] = [];
  const n = await migrateSafely(c, { folder: extra.folder ?? FOLDER, dir: d, say: (s) => said.push(s), env: extra.env ?? {} });
  return { n, said };
};

before(() => c.connect());
beforeEach(reset);
after(() => c.end());

test("first start applies the migrations and says how many; the second applies none", async () => {
  const d = dir();
  const a = await go(d);
  assert.ok(a.n > 0);
  assert.deepEqual(a.said, [`applied ${a.n} database migration${a.n > 1 ? "s" : ""}`]);
  const b = await go(d);
  assert.equal(b.n, 0);
  assert.deepEqual(b.said, []);
});

test("an empty database with an old keys file stops", async () => {
  const d = dir();
  keys(d);
  await assert.rejects(go(d), (e: Error) => /database is empty/.test(e.message) && /TORCA_NEW_DATABASE=1/.test(e.message) && e.message.includes("secrets.json") && e.message.split("\n").length === 3);
  assert.equal((await c.query("select to_regclass('public.users') as t")).rows[0].t, null);
});

test("the same with TORCA_NEW_DATABASE=1 starts", async () => {
  const d = dir();
  keys(d);
  assert.ok((await go(d, { env: { TORCA_NEW_DATABASE: "1" } })).n > 0);
});

test("keys from the environment do not count as an old installation", async () => {
  const d = dir();
  keys(d);
  const env = { AUTH_SECRET: "a", TOKEN_HMAC_KEY: "b", REQUEST_SIGNING_KEY: "c" };
  assert.ok((await go(d, { env })).n > 0);
});

test("an old keys file with a database that has data is fine", async () => {
  const d = dir();
  await go(d);
  keys(d);
  assert.equal((await go(d)).n, 0);
});

test("a migration this app does not know stops", async () => {
  const d = dir();
  await go(d);
  await c.query("insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 99999999999999)");
  await assert.rejects(go(d), (e: Error) => /does not know/.test(e.message) && /newer version/.test(e.message) && /restore a backup/.test(e.message));
});

test("a broken migration says what failed, changes nothing and never shows the password", async () => {
  const f = dir();
  cpSync(FOLDER, f, { recursive: true });
  const journal = join(f, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(journal, "utf8"));
  const when = Math.max(...j.entries.map((e: { when: number }) => e.when)) + 1000;
  j.entries.push({ idx: j.entries.length, version: "7", when, tag: "0001_broken", breakpoints: true });
  writeFileSync(journal, JSON.stringify(j));
  writeFileSync(join(f, "0001_broken.sql"), "CREATE TABLE fine_one (id int);\n--> statement-breakpoint\n\nSELECT * FROM table_that_is_not_there;\n");
  await assert.rejects(go(dir(), { folder: f }), (e: Error) => {
    assert.match(e.message, /0001_broken\.sql/);
    assert.match(e.message, /Statement: SELECT \* FROM table_that_is_not_there;/);
    assert.match(e.message, /table_that_is_not_there" does not exist/);
    assert.match(e.message, /Nothing was changed: all pending migrations were rolled back\./);
    assert.ok(!e.message.includes(new URL(URL_).password || "\0"));
    assert.ok(!e.message.includes(URL_));
    return true;
  });
  assert.equal((await c.query("select to_regclass('public.fine_one') as t")).rows[0].t, null);
  assert.equal((await c.query("select count(*)::int as n from drizzle.__drizzle_migrations")).rows[0].n, 0);
});

test("start.ts stops with the message and a non-zero exit", () => {
  const d = dir();
  keys(d);
  const r = spawnSync(process.execPath, [join(root, "scripts", "start.ts")], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: URL_, TORCA_WEB_DATA: d, AUTH_SECRET: "", TORCA_NEW_DATABASE: "" },
    timeout: 30000,
  });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /torca: the database is empty/);
  assert.ok(!r.stderr.includes(URL_));
  assert.ok(existsSync(join(d, "secrets.json")));
});
