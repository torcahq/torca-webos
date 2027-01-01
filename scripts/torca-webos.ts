/**
 * The admin's command: `torca-webos setup-code | reset-password <user ID> | backup | restore [--replace] | version`.
 * Exit codes: 0 done, 1 failed (the reason is on stderr), 2 wrong use, 3 (setup-code) there is an account already.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { root } from "./env.ts";

import { hashPassword } from "better-auth/crypto";
import pg from "pg";

import { appUrl } from "../src/auth/address.ts";
import { keepSetupCode, setupLink } from "../src/auth/setup-code.ts";
import { databaseUrl } from "../src/db/url.ts";
import { BackupError, restoreBackup, writeBackup } from "./backup.ts";

const USAGE = "Usage: torca-webos <setup-code | reset-password <user ID> | backup > file.tar | restore [--replace] < file.tar | version>";

class Fail extends Error {
  exit: number;
  constructor(message: string, exit = 1) {
    super(message);
    this.exit = exit;
  }
}

async function withDatabase<T>(run: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
  try {
    await c.connect();
  } catch (e) {
    throw new Fail(`The database does not answer: ${(e as Error).message || (e as { code?: string }).code || "no reason given"}`);
  }
  try {
    return await run(c);
  } finally {
    await c.end().catch(() => {});
  }
}

async function setupCode(): Promise<void> {
  const accounts = await withDatabase((c) => c.query("select 1 from users limit 1"));
  if (accounts.rowCount) throw new Fail(`There is an account already. Sign in at ${appUrl()}.`, 3);
  // the same code the app keeps: made here if the app has not started yet
  console.log(setupLink(keepSetupCode(process.env.TORCA_WEB_DATA?.trim() || join(root, "data"))));
}

async function resetPassword(name: string | undefined): Promise<void> {
  const id = name?.trim().toLowerCase();
  if (!id) throw new Fail("Say which user: torca-webos reset-password <user ID>");
  await withDatabase(async (c) => {
    const password = randomBytes(12).toString("base64url");
    const r = await c.query("update accounts a set password = $2, updated_at = now() from users u where a.user_id = u.id and a.provider_id = 'credential' and u.username = $1 returning u.id", [id, await hashPassword(password)]);
    if (!r.rowCount) throw new Fail(`No user "${id}".`);
    await c.query("delete from sessions where user_id = $1", [r.rows[0].id]);
    console.log(`New password for ${id}: ${password}\nChange it under Settings → Your account.`);
  });
}

const dataDir = () => process.env.TORCA_WEB_DATA?.trim() || join(root, "data");
const version = () => (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version;

async function backup(): Promise<void> {
  if (process.stdout.isTTY) throw new Fail("A backup is binary data, so it is not written to the screen. Send it to a file: torca-webos backup > backup.tar");
  try {
    const notes = await writeBackup(process.stdout, { folder: join(root, "db", "migrations"), dir: dataDir(), version: version() });
    for (const n of notes) console.error(n);
  } catch (e) {
    if (e instanceof BackupError) throw new Fail(e.message);
    throw e;
  }
  console.error("Backup done. The file holds the keys of this installation: keep it like a password.");
}

async function restore(replace: boolean): Promise<void> {
  if (process.stdin.isTTY) throw new Fail("Give the backup on standard input: torca-webos restore < backup.tar");
  try {
    await restoreBackup(process.stdin, { folder: join(root, "db", "migrations"), dir: dataDir(), version: version(), replace, say: (s) => console.error(s) });
  } catch (e) {
    if (e instanceof BackupError) throw new Fail(e.message);
    throw e;
  }
}

async function main(argv: string[]): Promise<number> {
  const [cmd, arg] = argv;
  try {
    if (cmd === "version") console.log((JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string }).version);
    else if (cmd === "setup-code") await setupCode();
    else if (cmd === "reset-password") await resetPassword(arg);
    else if (cmd === "backup" && argv.length === 1) await backup();
    else if (cmd === "restore" && argv.length === 1) await restore(false);
    else if (cmd === "restore" && argv.length === 2 && arg === "--replace") await restore(true);
    else {
      console.error(USAGE);
      return 2;
    }
    return 0;
  } catch (e) {
    console.error(e instanceof Error ? e.message : String(e));
    return e instanceof Fail ? e.exit : 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
