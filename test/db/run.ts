/**
 * Runs the database tests side by side, each file on a database of its own (they drop and rebuild the schema).
 * TEST_DATABASE_URL names a throwaway Postgres whose user may create databases: `npm run test:db [-- file ...]`.
 */
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres)");
const here = dirname(fileURLToPath(import.meta.url));
const only = process.argv.slice(2);
const files = readdirSync(here).filter((f) => f.endsWith(".test.ts") && (!only.length || only.some((o) => f.includes(o))));
const admin = new pg.Client({ connectionString: base });
await admin.connect();
let bad = 0;
const next = async () => {
  for (let f = files.shift(); f; f = files.shift()) {
    const name = `torca_test_${f.replace(/\W+/g, "_")}`;
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.query(`create database ${name}`);
    const url = new URL(base);
    url.pathname = `/${name}`;
    const [code, out] = await new Promise<[number, string]>((done) => {
      const p = spawn(process.execPath, ["--test", join(here, f!)], { env: { ...process.env, TEST_DATABASE_URL: url.toString() } });
      let text = "";
      p.stdout.on("data", (d) => (text += d));
      p.stderr.on("data", (d) => (text += d));
      p.on("exit", (c) => done([c ?? 1, text]));
    });
    await admin.query(`drop database if exists ${name} with (force)`);
    const n = /ℹ pass (\d+)/.exec(out)?.[1] ?? "?";
    console.log(`${code ? "FAIL" : "ok  "} ${f} (${n} passed)`);
    if (code) {
      bad++;
      console.log(out);
    }
  }
};
await Promise.all(Array.from({ length: 4 }, next));
await admin.end();
process.exit(bad ? 1 : 0);
