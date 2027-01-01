/**
 * `torca-webos backup` and `restore`, and the backup that start.ts makes before it migrates. A backup is a tar with
 * `database.dump` (pg_dump, custom format), `secrets.json` (the keys) and `about.json` (app version, last migration,
 * Postgres major). The Postgres tools run as child processes; the password goes to them in their environment only.
 */
import { spawn, type ChildProcess, type ChildProcessByStdio } from "node:child_process";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";

import { readMigrationFiles } from "drizzle-orm/migrator";
import pg from "pg";

import { databaseUrl } from "../src/db/url.ts";
import { readTar, TarError, writeTar } from "./tar.ts";

export class BackupError extends Error {}

export const KEYS = ["AUTH_SECRET", "TOKEN_HMAC_KEY", "REQUEST_SIGNING_KEY"];
const NAMES = ["database.dump", "secrets.json", "about.json"] as const;
const LOCK = 7410000; // the same lock as start.ts
const KEEP = 3;

type Env = Record<string, string | undefined>;

export type About = { app: string; lastMigration: number | null; postgres: number };

export type Options = {
  /** the folder with the migration files */
  folder: string;
  /** the data folder, where `secrets.json` is */
  dir: string;
  /** the app's version */
  version: string;
  env?: Env;
};

/** What a child process needs to reach the database: the address without the password, and the password by itself. */
function connection(env: Env): { url: string; password: string; env: Env } {
  const u = new URL(databaseUrl());
  const password = decodeURIComponent(u.password) || u.searchParams.get("password") || "";
  u.password = "";
  u.searchParams.delete("password"); // arguments can be seen by every user of the machine
  const child: Env = { ...process.env, ...env, PGPASSWORD: password || process.env.PGPASSWORD, PGCONNECT_TIMEOUT: "10" };
  delete child.DATABASE_URL;
  return { url: u.toString(), password, env: child };
}

/** What a key may be: an admin may set any of their own (base64 has + / =). */
const okKey = (v: unknown): v is string => typeof v === "string" && /^[\x20-\x7e]{1,1000}$/.test(v);

const redact = (s: string, password: string) => (password ? s.split(password).join("***").split(encodeURIComponent(password)).join("***") : s);

const TOOLS = "the PostgreSQL client tools (pg_dump, pg_restore and psql; in Alpine, the package postgresql19-client)";

type Run = { args: string[]; env: Env; password: string; stdin?: Readable; stdout?: number | "ignore" };

/** Runs a Postgres tool. Throws with its messages (password removed) if it fails. */
async function tool(cmd: string, r: Run): Promise<void> {
  await new Promise<void>((ok, bad) => {
    const p = spawn(cmd, r.args, { env: r.env as NodeJS.ProcessEnv, stdio: [r.stdin ? "pipe" : "ignore", r.stdout ?? "ignore", "pipe"] }) as ChildProcess;
    let err = "";
    p.stderr!.on("data", (d) => {
      if (err.length < 20000) err += d;
    });
    p.on("error", (e) => {
      if ((e as { code?: string }).code === "ENOENT") bad(new BackupError(`${cmd} was not found. This needs ${TOOLS}.`));
      else bad(new BackupError(`${cmd} could not start: ${redact(e.message, r.password)}`));
    });
    p.on("close", (code: number | null) => {
      if (code === 0) ok();
      else bad(new BackupError(`${cmd} failed${code === null ? "" : ` (exit ${code})`}:\n${redact(err.trim(), r.password) || "no message"}`));
    });
    if (r.stdin) {
      p.stdin!.on("error", () => {}); // the tool may stop reading; its exit code says why
      r.stdin.pipe(p.stdin!);
    }
  });
}

async function withClient<T>(run: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 5000 });
  try {
    await c.connect();
  } catch (e) {
    throw new BackupError(`The database does not answer: ${(e as Error).message || (e as { code?: string }).code || "no reason given"}`);
  }
  try {
    return await run(c);
  } finally {
    await c.end().catch(() => {});
  }
}

/** True if the database holds no table, view or sequence of its own. */
export async function isEmpty(c: pg.Client): Promise<boolean> {
  const r = await c.query(
    `select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname <> 'information_schema' and n.nspname not like 'pg\\_%' and c.relkind in ('r','p','v','m','S','f') limit 1`,
  );
  return r.rowCount === 0;
}

async function lastMigration(c: pg.Client): Promise<number | null> {
  const t = await c.query("select to_regclass('drizzle.__drizzle_migrations') as t");
  if (!t.rows[0].t) return null;
  const r = await c.query("select max(created_at) as m from drizzle.__drizzle_migrations");
  return r.rows[0].m === null ? null : Number(r.rows[0].m);
}

/** The keys this installation uses: from the environment, else from `secrets.json`. */
function currentKeys(o: Options): { keys: Record<string, string>; missing: string[] } {
  const env = o.env ?? process.env;
  const file = join(o.dir, "secrets.json");
  let kept: Record<string, string> = {};
  if (existsSync(file)) {
    try {
      kept = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new BackupError(`${file} cannot be read as JSON.`);
    }
  }
  const keys: Record<string, string> = {};
  for (const k of KEYS) {
    const v = env[k] || kept[k];
    if (v) keys[k] = v;
  }
  return { keys, missing: KEYS.filter((k) => !keys[k]) };
}

function privateDir(): string {
  return mkdtempSync(join(tmpdir(), "torca-backup-")); // mode 0700
}

/** Writes the backup tar to `out` (it does not close it). Returns what to tell the person. */
export async function writeBackup(out: Writable, o: Options): Promise<string[]> {
  const conn = connection(o.env ?? {});
  const notes: string[] = [];
  const { keys, missing } = currentKeys(o);
  if (missing.length) notes.push(`This backup has no ${missing.join(", ")}: the app has not made them yet.`);
  const bad = Object.keys(keys).filter((k) => !okKey(keys[k]));
  if (bad.length) throw new BackupError(`${bad.join(", ")} cannot be backed up: a key must be plain text on one line, at most 1000 characters.`);
  const about = await withClient(async (c): Promise<About> => ({
    app: o.version,
    lastMigration: await lastMigration(c),
    postgres: Math.floor(Number((await c.query("show server_version_num")).rows[0].server_version_num) / 10000),
  }));
  const tmp = privateDir();
  try {
    const dump = join(tmp, "database.dump");
    await tool("pg_dump", { args: ["--format=custom", "--no-password", `--file=${dump}`, `--dbname=${conn.url}`], env: conn.env, password: conn.password });
    await writeTar(out, [
      { name: "database.dump", path: dump, size: statSync(dump).size },
      { name: "secrets.json", data: Buffer.from(`${JSON.stringify(keys, null, 2)}\n`) },
      { name: "about.json", data: Buffer.from(`${JSON.stringify(about, null, 2)}\n`) },
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return notes;
}

/** The line that pg_restore 19 writes and Postgres 15 and 16 refuse. */
const REFUSED_LINE = "SET transaction_timeout = 0;";

/** Streams `file` (a SQL script) to `sink`, without REFUSED_LINE in its header. */
export async function filtered(file: string, sink: Writable): Promise<void> {
  let head = true; // the settings at the top, with the \restrict line the tools write since 2025; later such a line could only be data
  let dropped = false;
  let tail = "";
  const line = (l: string): string => {
    if (head && !dropped && l === REFUSED_LINE) {
      dropped = true;
      return "";
    }
    if (head && l !== "" && !/^(SET |SELECT |--|\\(un)?restrict )/.test(l)) head = false;
    return `${l}\n`;
  };
  // latin1 keeps every byte as it is, whatever the encoding of the data
  for await (const chunk of createReadStream(file, { encoding: "latin1" })) {
    if (sink.destroyed) return; // psql stopped: its exit code says why
    const lines = (tail + chunk).split("\n");
    tail = lines.pop()!;
    const text = lines.map(line).join("");
    if (text && !sink.write(text, "latin1")) await new Promise<void>((ok) => sink.once("drain", ok).once("close", ok));
  }
  if (tail) sink.write(line(tail).replace(/\n$/, ""), "latin1");
}

export type RestoreOptions = Options & { replace: boolean; say: (s: string) => void };

/** Reads a backup tar from `input` and restores it. Throws BackupError with a message for the person. */
export async function restoreBackup(input: Readable, o: RestoreOptions): Promise<void> {
  const env = o.env ?? process.env;
  const conn = connection(o.env ?? {});
  const tmp = privateDir();
  try {
    try {
      await readTar(input, NAMES, (n) => join(tmp, n), (n) => (n === "database.dump" ? Infinity : 1 << 20));
    } catch (e) {
      if (e instanceof TarError) throw new BackupError(e.message);
      throw e;
    }
    const missing = NAMES.filter((n) => !existsSync(join(tmp, n)));
    if (missing.length) throw new BackupError(`This is not a complete backup: ${missing.join(", ")} is missing.`);

    let about: About;
    let secrets: Record<string, string>;
    try {
      about = JSON.parse(readFileSync(join(tmp, "about.json"), "utf8"));
      secrets = JSON.parse(readFileSync(join(tmp, "secrets.json"), "utf8"));
    } catch {
      throw new BackupError("This is not a backup made by torca-webos (about.json or secrets.json cannot be read).");
    }
    const okSecrets = secrets && typeof secrets === "object" && !Array.isArray(secrets) && Object.entries(secrets).every(([k, v]) => KEYS.includes(k) && okKey(v));
    if (!okSecrets || typeof about?.app !== "string" || !(about.lastMigration === null || Number.isSafeInteger(about.lastMigration))) throw new BackupError("This is not a backup made by torca-webos (its about.json or secrets.json is not what is expected).");
    const known = new Set(readMigrationFiles({ migrationsFolder: o.folder }).map((f) => f.folderMillis));
    if (about.lastMigration !== null && !known.has(about.lastMigration))
      throw new BackupError(`This backup was made by a newer version of the app (${about.app}; this is ${o.version}): it has a database migration this version does not know.\nRun the newer version to restore it.`);

    await withClient(async (c) => {
      await c.query("select pg_advisory_lock($1)", [LOCK]); // an app that starts now waits until this is done
      if (!o.replace && !(await isEmpty(c)))
        throw new BackupError("The database is not empty, so nothing was restored.\nTo replace what is in it with the backup, run the command again with --replace.");
      const sql = join(tmp, "restore.sql");
      const fd = createWriteStream(sql, { mode: 0o600 });
      await new Promise<void>((ok, bad) => fd.once("open", () => ok()).once("error", bad));
      try {
        await tool("pg_restore", { args: ["--no-owner", "-f", "-", join(tmp, "database.dump")], env: conn.env, password: conn.password, stdout: (fd as unknown as { fd: number }).fd });
      } finally {
        fd.end();
        await new Promise<void>((ok) => fd.once("close", () => ok()));
      }
      // the whole script goes to psql in one go, so a failed pg_restore never leaves half of it to be committed
      const psql = spawn("psql", ["-v", "ON_ERROR_STOP=1", "--single-transaction", "-q", "--no-password", `--dbname=${conn.url}`], { env: conn.env as NodeJS.ProcessEnv, stdio: ["pipe", "ignore", "pipe"] }) as ChildProcessByStdio<Writable, null, Readable>;
      let err = "";
      psql.stderr.on("data", (d) => {
        if (err.length < 20000) err += d;
      });
      const finished = new Promise<void>((ok, bad) => {
        psql.on("error", (e) => bad(new BackupError((e as { code?: string }).code === "ENOENT" ? `psql was not found. This needs ${TOOLS}.` : `psql could not start: ${redact(e.message, conn.password)}`)));
        psql.on("close", (code) => (code === 0 ? ok() : bad(new BackupError(`The restore failed and was rolled back; the database is as it was.\n${redact(err.trim(), conn.password) || `psql exit ${code}`}`))));
      });
      psql.stdin.on("error", () => {});
      if (o.replace) psql.stdin.write("DROP SCHEMA IF EXISTS public CASCADE;\nDROP SCHEMA IF EXISTS drizzle CASCADE;\nCREATE SCHEMA public;\n");
      try {
        await filtered(sql, psql.stdin);
      } catch (e) {
        psql.kill(); // never let psql commit a script that was cut short
        await finished.catch(() => {});
        throw e;
      }
      psql.stdin.end();
      await finished;
    });

    // only now, with the data in, the keys
    const file = join(o.dir, "secrets.json");
    mkdirSync(o.dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.new`, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
    o.say(`restored the database and wrote the keys to ${file}. Start the app again to use them.`);
    const overridden = KEYS.filter((k) => env[k] && secrets[k] && env[k] !== secrets[k]);
    if (overridden.length) o.say(`warning: ${overridden.join(", ")} is set in the environment and differs from the backup; the environment wins, so change it to the backed-up value`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const STAMP = /-(\d{8}T\d{9}Z)\.tar$/;

/** `before-<version>-<time>.tar`, UTC, to the millisecond. */
export const backupName = (version: string, now: Date) => `before-${version.replace(/[^\w.+-]/g, "_")}-${now.toISOString().replace(/[-:]/g, "").replace(".", "")}.tar`;

/** Deletes all but the newest `keep` automatic backups in `folder`. Other files stay. */
export function pruneBackups(folder: string, keep = KEEP): string[] {
  const mine = readdirSync(folder).filter((f) => f.startsWith("before-") && STAMP.test(f)).sort((a, b) => STAMP.exec(a)![1].localeCompare(STAMP.exec(b)![1]));
  const old = mine.slice(0, Math.max(0, mine.length - keep));
  for (const f of old) unlinkSync(join(folder, f));
  return old;
}

/** Writes `<data>/backups/before-<version>-<time>.tar` (0600) and keeps the newest 3. Returns the path. */
export async function backupBeforeMigrating(o: Options & { now?: Date }): Promise<string> {
  const folder = join(o.dir, "backups");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, backupName(o.version, o.now ?? new Date()));
  const part = `${path}.part`;
  const out = createWriteStream(part, { flags: "w", mode: 0o600 });
  const closed = new Promise<void>((ok, bad) => out.once("close", ok).once("error", bad));
  closed.catch(() => {});
  try {
    await writeBackup(out, o);
    out.end();
    await closed;
    renameSync(part, path);
  } catch (e) {
    out.destroy();
    rmSync(part, { force: true });
    throw e;
  }
  pruneBackups(folder);
  for (const f of readdirSync(folder)) if (/^before-.*\.tar\.part$/.test(f)) rmSync(join(folder, f), { force: true }); // left by a start that was killed; the lock keeps other starts out
  return path;
}
