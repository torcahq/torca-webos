/** `torca-webos backup` and `restore`, and the backup before a migration, against a real Postgres. Run: `npm run test:db`. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { backupBeforeMigrating } from "../../scripts/backup.ts";
import { migrateSafely } from "../../scripts/database.ts";
import { writeTar } from "../../scripts/tar.ts";

const root = join(import.meta.dirname, "..", "..");
const FOLDER = join(root, "db", "migrations");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
const noTools = spawnSync("pg_dump", ["--version"]).error || spawnSync("psql", ["--version"]).error || spawnSync("pg_restore", ["--version"]).error;
const skip = noTools ? "pg_dump, pg_restore or psql is not installed (the PostgreSQL client tools): install them to run this test" : false;
if (skip) console.log(`# skipped: ${skip}`);

const KEYS = { AUTH_SECRET: "torca_as_test", TOKEN_HMAC_KEY: "torca_hk_test", REQUEST_SIGNING_KEY: "torca_sk_test" };
const PASSWORD = new URL(URL_).password;
const admin = new pg.Client({ connectionString: URL_ });
const made: string[] = [];
const dir = () => mkdtempSync(join(tmpdir(), "torca-bk-"));
let n = 0;

/** A new database, with the migrations if asked. */
async function fresh(migrated = true): Promise<string> {
  const name = `${new URL(URL_!).pathname.slice(1)}_b${++n}`;
  await admin.query(`drop database if exists ${name} with (force)`);
  await admin.query(`create database ${name}`);
  made.push(name);
  const u = new URL(URL_!);
  u.pathname = `/${name}`;
  if (migrated) {
    const p = new pg.Pool({ connectionString: u.toString(), max: 1 });
    await migrate(drizzle(p), { migrationsFolder: FOLDER });
    await p.end();
  }
  return u.toString();
}
const query = async (url: string, sql: string) => {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(sql)).rows;
  } finally {
    await c.end();
  }
};
const cli = (args: string[], url: string, data: string, input?: Buffer) =>
  spawnSync(process.execPath, [join(root, "scripts", "torca-webos.ts"), ...args], {
    input,
    env: { ...process.env, DATABASE_URL: url, TORCA_WEB_DATA: data, AUTH_SECRET: "", TOKEN_HMAC_KEY: "", REQUEST_SIGNING_KEY: "" },
    maxBuffer: 1 << 28,
  });
const text = (r: { stdout: Buffer; stderr: Buffer }) => `${r.stdout.toString("latin1")}${r.stderr.toString("latin1")}`;
const seed = async (url: string) => {
  await query(url, `update workspaces set name = 'Default';
    insert into users (id, name, email, username, role) values ('u1', 'Ann', 'ann@users.invalid', 'ann', 'admin');
    insert into bridges (org_id, name) values ('default', 'laptop'), ('default', 'server')`);
};
const state = (url: string) => query(url, "select (select json_agg(u order by id) from users u) as users, (select json_agg(b order by name) from bridges b) as bridges");

before(() => admin.connect());
after(async () => {
  for (const name of made) await admin.query(`drop database if exists ${name} with (force)`);
  await admin.end();
});

/** A backup of `url` made by the command, with the keys in a data folder of its own. */
function backUp(url: string) {
  const d = dir();
  writeFileSync(join(d, "secrets.json"), JSON.stringify(KEYS));
  const r = cli(["backup"], url, d);
  assert.equal(r.status, 0, text(r));
  return r.stdout;
}

test("backup then restore into a new database gives the same users, Bridges and keys", { skip }, async () => {
  const src = await fresh();
  await seed(src);
  const tar = backUp(src);
  const list = spawnSync("tar", ["-tf", "-"], { input: tar, encoding: "utf8" });
  if (!list.error) assert.equal(list.stdout, "database.dump\nsecrets.json\nabout.json\n");
  const target = await fresh(false);
  const data = dir();
  const r = cli(["restore"], target, data, tar);
  assert.equal(r.status, 0, text(r));
  assert.deepEqual(await state(target), await state(src));
  assert.deepEqual(JSON.parse(readFileSync(join(data, "secrets.json"), "utf8")), KEYS);
  assert.equal(statSync(join(data, "secrets.json")).mode & 0o777, 0o600);
  assert.equal((await query(target, "select count(*)::int as n from drizzle.__drizzle_migrations"))[0].n, (await query(src, "select count(*)::int as n from drizzle.__drizzle_migrations"))[0].n);
});

test("keys an admin made themselves (base64) come back as they were", { skip }, async () => {
  const keys = { AUTH_SECRET: "a+b/c==", TOKEN_HMAC_KEY: "own key with spaces!", REQUEST_SIGNING_KEY: "x/y+z=" };
  const from = dir();
  writeFileSync(join(from, "secrets.json"), JSON.stringify(keys));
  const tar = cli(["backup"], await fresh(), from);
  assert.equal(tar.status, 0, text(tar));
  const to = dir();
  const r = cli(["restore"], await fresh(false), to, tar.stdout);
  assert.equal(r.status, 0, text(r));
  assert.deepEqual(JSON.parse(readFileSync(join(to, "secrets.json"), "utf8")), keys);
});

test("backup says what it holds on stderr and only the tar on stdout", { skip }, async () => {
  const r = cli(["backup"], await fresh(), dir());
  assert.equal(r.status, 0);
  assert.match(r.stderr.toString(), /keys/);
  assert.match(r.stderr.toString(), /like a password/);
  assert.match(r.stderr.toString(), /no AUTH_SECRET/); // no keys file in this data folder
});

test("a database that is not empty is refused without --replace, and replaced with it", { skip }, async () => {
  const src = await fresh();
  await seed(src);
  const tar = backUp(src);
  const target = await fresh();
  await query(target, "update workspaces set name = 'Other'");
  const data = dir();
  const r = cli(["restore"], target, data, tar);
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /not empty/);
  assert.match(r.stderr.toString(), /--replace/);
  assert.equal((await query(target, "select name from workspaces"))[0].name, "Other");
  assert.equal(existsSync(join(data, "secrets.json")), false);
  const again = cli(["restore", "--replace"], target, data, tar);
  assert.equal(again.status, 0, text(again));
  assert.deepEqual(await state(target), await state(src));
  assert.ok(existsSync(join(data, "secrets.json")));
});

test("a broken dump with --replace keeps the old data and writes no keys", { skip }, async () => {
  const src = await fresh();
  await seed(src);
  const good = backUp(src);
  const target = await fresh();
  await query(target, "update workspaces set name = 'Old'");
  const entries = async (dump: Buffer) => {
    const out = new PassThrough();
    const parts: Buffer[] = [];
    out.on("data", (d) => parts.push(d));
    await writeTar(out, [
      { name: "database.dump", data: dump },
      { name: "secrets.json", data: Buffer.from(JSON.stringify(KEYS)) },
      { name: "about.json", data: Buffer.from(JSON.stringify({ app: "0.1.0", lastMigration: null, postgres: 16 })) },
    ]);
    return Buffer.concat(parts);
  };
  const data = dir();
  const garbage = cli(["restore", "--replace"], target, data, await entries(Buffer.from("this is not a dump".repeat(100))));
  assert.equal(garbage.status, 1);
  assert.equal((await query(target, "select name from workspaces"))[0].name, "Old");

  // a dump that is fine for pg_restore but fails half way in psql: it makes a schema that is already there
  await query(src, "create schema extra");
  await query(target, "create schema extra");
  const bad = backUp(src);
  const inner = spawnSync("tar", ["-xOf", "-", "database.dump"], { input: bad, maxBuffer: 1 << 28 });
  if (!inner.error) {
    const r = cli(["restore", "--replace"], target, data, await entries(inner.stdout));
    assert.equal(r.status, 1);
    assert.match(r.stderr.toString(), /rolled back/);
    assert.equal((await query(target, "select name from workspaces"))[0].name, "Old");
    assert.equal((await query(target, "select count(*)::int as n from bridges"))[0].n, 0);
  }
  assert.equal(existsSync(join(data, "secrets.json")), false);
  assert.ok(good.length > 0);
});

test("a backup from a newer app is refused", { skip }, async () => {
  const src = await fresh();
  await query(src, "insert into drizzle.__drizzle_migrations (hash, created_at) values ('x', 99999999999999)");
  const tar = backUp(src);
  const target = await fresh(false);
  const r = cli(["restore"], target, dir(), tar);
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /newer version/);
  assert.equal((await query(target, "select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public'"))[0].n, 0);
});

test("a tar with a path like ../x is refused", { skip }, async () => {
  const out = new PassThrough();
  const parts: Buffer[] = [];
  out.on("data", (d) => parts.push(d));
  await writeTar(out, [{ name: "../x", data: Buffer.from("x") }]);
  const target = await fresh(false);
  const data = dir();
  const r = cli(["restore"], target, data, Buffer.concat(parts));
  assert.equal(r.status, 1);
  assert.match(r.stderr.toString(), /refused/);
  assert.equal(existsSync(join(data, "..", "x")), false);
});

test("only 3 automatic backups stay, 0600, and other files are left alone", { skip }, async () => {
  const url = await fresh();
  await seed(url);
  const d = dir();
  writeFileSync(join(d, "secrets.json"), JSON.stringify(KEYS));
  const was = { ...process.env };
  process.env.DATABASE_URL = url;
  try {
    let last = "";
    for (let i = 0; i < 5; i++) last = await backupBeforeMigrating({ folder: FOLDER, dir: d, version: "1.2.3", now: new Date(Date.UTC(2027, 0, 1, 12, 0, i)) });
    assert.equal(statSync(last).mode & 0o777, 0o600);
    writeFileSync(join(d, "backups", "mine.tar"), "x");
    await backupBeforeMigrating({ folder: FOLDER, dir: d, version: "1.2.3", now: new Date(Date.UTC(2027, 0, 1, 12, 0, 9)) });
  } finally {
    process.env.DATABASE_URL = was.DATABASE_URL;
  }
  const files = readdirSync(join(d, "backups")).sort();
  assert.equal(files.length, 4);
  assert.deepEqual(files.filter((f) => f.startsWith("before-")).map((f) => f.slice(-23, -4)), ["20270101T120003000Z", "20270101T120004000Z", "20270101T120009000Z"]);
  assert.ok(files.includes("mine.tar"));
  assert.ok(files.every((f) => !f.endsWith(".part")));
});

/** A copy of the migrations with one more, that fails. */
function brokenFolder() {
  const f = dir();
  cpSync(FOLDER, f, { recursive: true });
  const journal = join(f, "meta", "_journal.json");
  const j = JSON.parse(readFileSync(journal, "utf8"));
  j.entries.push({ idx: j.entries.length, version: "7", when: Math.max(...j.entries.map((e: { when: number }) => e.when)) + 1000, tag: "0001_broken", breakpoints: true });
  writeFileSync(journal, JSON.stringify(j));
  writeFileSync(join(f, "0001_broken.sql"), "SELECT * FROM table_that_is_not_there;\n");
  return f;
}

test("before a migration: backs up, names the file in a failure, can be turned off, and a failed backup stops", { skip }, async () => {
  const url = await fresh();
  await seed(url);
  const d = dir();
  writeFileSync(join(d, "secrets.json"), JSON.stringify(KEYS));
  const folder = brokenFolder();
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const was = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  try {
    const said: string[] = [];
    const run = (env: Record<string, string>, backup = () => backupBeforeMigrating({ folder, dir: d, version: "9.9.9" })) => migrateSafely(c, { folder, dir: d, say: (s) => said.push(s), env, backup });
    await assert.rejects(run({}), (e: Error) => {
      const file = readdirSync(join(d, "backups")).find((f) => f.startsWith("before-9.9.9-"))!;
      assert.ok(file);
      assert.ok(e.message.includes(join(d, "backups", file)));
      assert.ok(!e.message.includes(PASSWORD));
      return true;
    });
    assert.equal(readdirSync(join(d, "backups")).length, 1);
    await assert.rejects(run({ TORCA_BACKUP_BEFORE_MIGRATE: "0" }), /migration failed/);
    assert.equal(readdirSync(join(d, "backups")).length, 1);
    await assert.rejects(run({}, async () => { throw new Error("disk full"); }), (e: Error) => /could not back up/.test(e.message) && /disk full/.test(e.message) && /TORCA_BACKUP_BEFORE_MIGRATE=0/.test(e.message) && !/migration failed/.test(e.message));
  } finally {
    process.env.DATABASE_URL = was;
    await c.end();
  }
});

test("an empty database is not backed up before its first migration", { skip }, async () => {
  const url = await fresh(false);
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  let called = false;
  try {
    await migrateSafely(c, { folder: FOLDER, dir: dir(), say: () => {}, env: { TORCA_NEW_DATABASE: "1" }, backup: async () => ((called = true), "x") });
  } finally {
    await c.end();
  }
  assert.equal(called, false);
});

test("no password in any output, also when the database refuses", { skip }, async () => {
  const src = await fresh();
  await seed(src);
  const tar = backUp(src);
  const r1 = cli(["restore"], src, dir(), tar);
  assert.ok(!text(r1).includes(PASSWORD));
  const u = new URL(src);
  u.password = "wrong-password-xyz";
  const r2 = cli(["backup"], u.toString(), dir());
  assert.equal(r2.status, 1);
  assert.ok(!text(r2).includes("wrong-password-xyz"));
  const r3 = cli(["restore", "--replace"], u.toString(), dir(), tar);
  assert.equal(r3.status, 1);
  assert.ok(!text(r3).includes("wrong-password-xyz"));
  assert.ok(!r2.stdout.toString("latin1").includes(PASSWORD) || !PASSWORD);
});
