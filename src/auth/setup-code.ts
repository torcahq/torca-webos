/**
 * The setup code: kept in `<data folder>/setup-code` (mode 0600) while there is no account, so every start shows the same
 * one. A TORCA_SETUP_CODE set by the operator wins and is never written. No Next.js imports: scripts load this file too.
 */
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, linkSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { appUrl } from "./address.ts";

export const SETUP_CODE_FILE = "setup-code";
const SHAPE = /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/;

/** The data folder: TORCA_WEB_DATA, else ./data of the working folder. */
export const dataDir = (env: Record<string, string | undefined> = process.env) => env.TORCA_WEB_DATA?.trim() || join(process.cwd(), "data");

/** 12 letters and digits without look-alikes: 60 bits. */
export const newCode = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[randomInt(32)]).join("")).join("-");

/** The link that opens the setup screen. The code is in the fragment: browsers never send it, so no proxy log holds it. */
export const setupLink = (code: string) => `${appUrl()}/setup#code=${encodeURIComponent(code)}`;

/** The kept code, or null when there is none or the file is not a code. */
export function readKeptCode(dir: string): string | null {
  try {
    const t = readFileSync(join(dir, SETUP_CODE_FILE), "utf8").trim();
    return SHAPE.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** Deletes the file. Never throws; returns the reason when it could not. */
export function removeSetupCodeFile(dir: string): string | null {
  try {
    unlinkSync(join(dir, SETUP_CODE_FILE));
    return null;
  } catch (e) {
    return (e as { code?: string }).code === "ENOENT" ? null : (e as Error).message;
  }
}

/**
 * The code to use while there is no account: the operator's, else the kept one, else a new one. The app and the `setup-code`
 * command may both get here at once: a link never replaces a file, so the first code written wins and both return it.
 */
export function keepSetupCode(dir: string, env: Record<string, string | undefined> = process.env): string {
  const own = env.TORCA_SETUP_CODE?.trim();
  if (own) return own;
  const file = join(dir, SETUP_CODE_FILE);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (let i = 0; i < 5; i++) {
    const kept = readKeptCode(dir);
    if (kept) return kept;
    const code = newCode();
    const draft = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(draft, `${code}\n`, { mode: 0o600, flag: "wx" });
    try {
      linkSync(draft, file);
      return code;
    } catch (e) {
      if ((e as { code?: string }).code !== "EEXIST") throw e;
      // written by the other process since we looked: the next turn reads it. Still no code in it: junk, so it goes.
      if (!readKeptCode(dir)) rmSync(file, { force: true });
    } finally {
      rmSync(draft, { force: true });
    }
  }
  throw new Error(`cannot keep a setup code in ${file}`);
}

/** For a start when an account exists: a left-over file is removed. */
export const dropLeftOver = (dir: string) => (existsSync(join(dir, SETUP_CODE_FILE)) ? removeSetupCodeFile(dir) : null);
