/** The `torca-webos` command against a real Postgres (TEST_DATABASE_URL, rebuilt here). Run: `npm run test:db`. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { before, after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
const data = mkdtempSync(join(tmpdir(), "torca-webos-"));
const pool = new pg.Pool({ connectionString: URL_, max: 1 });

const run = (args: string[], env: Record<string, string | undefined> = {}) => {
  const r = spawnSync(process.execPath, [join(root, "scripts", "torca-webos.ts"), ...args], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: URL_, TORCA_WEB_DATA: data, TORCA_WEB_URL: "https://torca.example.com", TORCA_SETUP_CODE: "", ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};

before(async () => {
  await pool.query("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;");
  await migrate(drizzle(pool), { migrationsFolder: join(root, "db", "migrations") });
});
after(() => pool.end());

test("setup-code prints only the link, and the same link the second time", () => {
  const a = run(["setup-code"]);
  assert.equal(a.code, 0, a.err);
  assert.match(a.out, /^https:\/\/torca\.example\.com\/setup#code=[A-Z0-9]{4}(-[A-Z0-9]{4}){2}\n$/);
  assert.equal(a.err, "");
  assert.equal(run(["setup-code"]).out, a.out);
});

test("the operator's own code is used and not written", () => {
  const other = mkdtempSync(join(tmpdir(), "torca-webos-"));
  const r = run(["setup-code"], { TORCA_SETUP_CODE: "OWN-CODE", TORCA_WEB_DATA: other });
  assert.equal(r.out, "https://torca.example.com/setup#code=OWN-CODE\n");
  assert.equal(existsSync(join(other, "setup-code")), false);
});

test("with an account it exits 3, even if the file is still there", async () => {
  assert.ok(existsSync(join(data, "setup-code")));
  await pool.query("insert into users (id, name, email, username, role) values ('u1', 'ann', 'ann@users.invalid', 'ann', 'admin')");
  const r = run(["setup-code"]);
  assert.equal(r.code, 3);
  assert.equal(r.out, "");
  assert.equal(r.err, "There is an account already. Sign in at https://torca.example.com.\n");
});

test("without a database it exits 1 and says why", () => {
  const r = run(["setup-code"], { DATABASE_URL: "postgres://nobody:x@127.0.0.1:1/none" });
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.ok(r.err.trim().length > 0);
  assert.equal(run(["setup-code"], { DATABASE_URL: "" }).code, 1);
});

test("version, no subcommand, unknown subcommand, reset-password without an ID", () => {
  assert.match(run(["version"]).out, /^\d+\.\d+\.\d+/);
  assert.equal(run([]).code, 2);
  assert.equal(run(["nope"]).code, 2);
  assert.match(run([]).err, /^Usage:/);
  assert.equal(run(["reset-password"]).code, 1);
  assert.equal(run(["reset-password", "nobody"]).code, 1);
});
