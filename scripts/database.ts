/**
 * Checks the database before and around the migration (called from start.ts, under its advisory lock): refuses an empty
 * database that should hold data, refuses a database that is newer than this app, and explains a failed migration.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { readMigrationFiles } from "drizzle-orm/migrator";
import type pg from "pg";

import { isEmpty } from "./backup.ts";

const KEYS = ["AUTH_SECRET", "TOKEN_HMAC_KEY", "REQUEST_SIGNING_KEY"];

type Options = {
  /** the folder with the migration files and `meta/_journal.json` */
  folder: string;
  /** the folder of `secrets.json` */
  dir: string;
  say: (s: string) => void;
  env?: Record<string, string | undefined>;
  /** writes a backup of the database and returns its path; called before a migration runs on a database that has data */
  backup?: () => Promise<string>;
};

/** The `created_at` of every applied migration. Nothing if the migration table is not there yet. */
async function applied(c: pg.Client): Promise<number[]> {
  const t = await c.query("select to_regclass('drizzle.__drizzle_migrations') as t");
  if (!t.rows[0].t) return [];
  return (await c.query("select created_at from drizzle.__drizzle_migrations")).rows.map((r) => Number(r.created_at));
}

const firstLine = (s: string) => s.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

/** Throws an error whose message is meant for the person who starts the app. Returns how many migrations it applied. */
export async function migrateSafely(c: pg.Client, o: Options): Promise<number> {
  const env = o.env ?? process.env;
  const files = readMigrationFiles({ migrationsFolder: o.folder });
  const tags: string[] = (JSON.parse(readFileSync(join(o.folder, "meta", "_journal.json"), "utf8")).entries as { tag: string }[]).map((e) => e.tag);
  const known = new Set(files.map((f) => f.folderMillis));
  const done = await applied(c);

  const unknown = done.filter((d) => !known.has(d));
  if (unknown.length)
    throw new Error(
      `the database has ${unknown.length} migration${unknown.length > 1 ? "s" : ""} that this version of the app does not know, so it was made by a newer version.\n` +
        "Run the newer version, or restore a backup of the database from before it was upgraded.",
    );

  const keysFromEnv = KEYS.every((k) => env[k]);
  const keysFile = join(o.dir, "secrets.json");
  if (!done.length && !keysFromEnv && existsSync(keysFile) && env.TORCA_NEW_DATABASE !== "1") {
    const day = statSync(keysFile).mtime.toISOString().slice(0, 10);
    throw new Error(
      `the database is empty, but this installation was set up before (the keys file ${keysFile} is from ${day}).\n` +
        "If you changed the Postgres image, your data is still in the old volume: go back to the old image.\n" +
        "To start afresh on purpose, set TORCA_NEW_DATABASE=1 for one start.",
    );
  }

  const last = done.length ? Math.max(...done) : -Infinity;
  const pending = files.map((f, i) => ({ ...f, tag: tags[i] })).filter((f) => f.folderMillis > last);
  let saved = "";
  if (pending.length && o.backup && env.TORCA_BACKUP_BEFORE_MIGRATE !== "0" && !(await isEmpty(c))) {
    try {
      saved = await o.backup();
      o.say(`backed up the database to ${saved} before migrating`);
    } catch (e) {
      throw new Error(`could not back up the database before migrating: ${e instanceof Error ? e.message : e}\nNothing was changed. To migrate without a backup, set TORCA_BACKUP_BEFORE_MIGRATE=0.`);
    }
  }
  try {
    await migrate(drizzle(c), { migrationsFolder: o.folder });
  } catch (e) {
    const err = e as { query?: string; cause?: { message?: string }; message?: string };
    const reason = err.cause?.message ?? err.message ?? "unknown error";
    const stmt = typeof err.query === "string" ? err.query : "";
    const file = pending.find((p) => stmt && p.sql.some((s) => s === stmt)) ?? (pending.length === 1 ? pending[0] : undefined);
    throw new Error(
      [
        `a database migration failed${file?.tag ? ` (${file.tag}.sql)` : ""}.`,
        stmt ? `Statement: ${firstLine(stmt)}` : "",
        `The database says: ${reason}`,
        "Nothing was changed: all pending migrations were rolled back.",
        saved ? `The backup from before it is in ${saved}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  }
  if (pending.length) o.say(`applied ${pending.length} database migration${pending.length > 1 ? "s" : ""}`);
  return pending.length;
}
