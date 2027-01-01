/**
 * The three keys of an installation, made on the first start and kept in one file that only this user can read
 * (`<data folder>/secrets.json`, mode 0600). A key set in the environment wins and is not written. Losing the file signs
 * everybody out and means a new token for every Bridge, so back it up with the database.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const key = (prefix: string) => prefix + randomBytes(32).toString("base64url");
const MAKE: Record<string, () => string> = {
  /** signs the sessions */
  AUTH_SECRET: () => key("torca_as_"),
  /** hashes connection tokens: the database never holds a token */
  TOKEN_HMAC_KEY: () => key("torca_hk_"),
  /** signs what this app asks a Bridge to do (an Ed25519 seed) */
  REQUEST_SIGNING_KEY: () => key("torca_sk_"),
};

/** Fills in what `env` lacks. Returns the names of the keys it made. */
export function ensureSecrets(dir: string, env: Record<string, string | undefined> = process.env): string[] {
  const missing = Object.keys(MAKE).filter((k) => !env[k]);
  if (!missing.length) return [];
  const file = join(dir, "secrets.json");
  const kept = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
  const made = missing.filter((k) => !kept[k]);
  for (const k of made) kept[k] = MAKE[k]();
  if (made.length) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${file}.new`, `${JSON.stringify(kept, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
  for (const k of missing) env[k] = kept[k];
  return made;
}
