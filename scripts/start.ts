/**
 * Starts the app (`npm start`, `npm run dev`): waits for the database, applies the migrations, makes the keys on the first
 * start, keeps the setup code while there is no account, then runs Next.js.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { root } from "./env.ts";

import pg from "pg";

import { dropLeftOver, keepSetupCode, setupLink } from "../src/auth/setup-code.ts";
import { databaseUrl } from "../src/db/url.ts";
import { backupBeforeMigrating } from "./backup.ts";
import { migrateSafely } from "./database.ts";
import { ensureSecrets } from "./secrets.ts";

const say = (s: string) => console.log(`torca: ${s}`);
const WAIT_S = 60;

async function connect(): Promise<pg.Client> {
  for (let i = 0; ; i++) {
    const c = new pg.Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
    try {
      await c.connect();
      return c;
    } catch (e) {
      await c.end().catch(() => {});
      const code = (e as { code?: string }).code ?? "";
      // a wrong password or name does not get better by waiting
      if (/^(28|3D)/.test(code) || i >= WAIT_S) throw new Error(`the database does not answer: ${(e as Error).message || code}`);
      if (i === 0) say("waiting for the database");
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

async function main() {
  const c = await connect();
  try {
    await c.query("select pg_advisory_lock(7410000)"); // two starts at once: one migrates, the other waits
    const dir = process.env.TORCA_WEB_DATA?.trim() || join(root, "data");
    process.env.TORCA_WEB_DATA = dir; // the app deletes the setup code file from here
    const folder = join(root, "db", "migrations");
    const version = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;
    await migrateSafely(c, { folder, dir, say, backup: () => backupBeforeMigrating({ folder, dir, version }) });
    await c.query("select pg_advisory_unlock(7410000)");
    if (ensureSecrets(dir).length) say(`made new keys in ${join(dir, "secrets.json")}; back this file up with the database`);
    if (!(await c.query("select 1 from users limit 1")).rowCount) {
      process.env.TORCA_SETUP_CODE = keepSetupCode(dir);
      say("open this link to create the admin account:");
      console.log(setupLink(process.env.TORCA_SETUP_CODE));
    } else {
      const why = dropLeftOver(dir);
      if (why) say(`could not delete the old setup code file: ${why}`);
    }
  } finally {
    await c.end();
  }
  const port = process.env.PORT || "3310";
  const host = process.env.HOST || "127.0.0.1";
  const standalone = join(root, "server.js"); // only in the container image
  let args: string[];
  if (process.argv[2] !== "dev" && existsSync(standalone)) {
    process.env.PORT = port;
    process.env.HOSTNAME = host;
    args = [standalone];
  } else {
    args = [join(root, "node_modules", "next", "dist", "bin", "next"), process.argv[2] === "dev" ? "dev" : "start", "-p", port, "-H", host];
  }
  const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit" });
  for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => child.kill(s));
  child.on("exit", (code) => process.exit(code ?? 0));
}

main().catch((e) => {
  console.error(`torca: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
});
