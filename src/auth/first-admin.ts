/**
 * The first account, an admin. It needs the setup code (`torca-webos setup-code` shows the link) while there is no account, so a stranger who
 * finds the address first cannot take the app over. A lock in the database lets only one be made.
 */
import { createHash, timingSafeEqual } from "node:crypto";

import { sql } from "drizzle-orm";

import { db } from "@/db/client";
import { users } from "@/db/schema";

import { auth } from "./auth";
import { dataDir, removeSetupCodeFile } from "./setup-code";
import { placeholderEmail, refusePassword, refuseUserId } from "./rules";

const LOCK = 7_410_001;

export async function hasUsers(): Promise<boolean> {
  return (await db().select({ id: users.id }).from(users).limit(1)).length > 0;
}

const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** The answer for a wrong code: the form shows the code field again. */
export const WRONG_CODE = "That is not the setup code. Run torca-webos setup-code on the server to get it.";

/** Null when made, else why not. */
export async function createFirstAdmin(o: { code: string; username: string; password: string }): Promise<string | null> {
  const code = process.env.TORCA_SETUP_CODE;
  if (!code) return "There is no setup code. Restart the app, then run torca-webos setup-code on the server.";
  if (!same(o.code.trim().toUpperCase(), code.trim().toUpperCase())) return WRONG_CODE;
  const bad = refuseUserId(o.username) ?? refusePassword(o.password);
  if (bad) return bad;
  return db().transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${LOCK})`);
    if (await hasUsers()) return "There is already an account. Sign in instead.";
    await auth().api.createUser({ body: { email: placeholderEmail(o.username), name: o.username, password: o.password, role: "admin", data: { username: o.username, displayUsername: o.username } } });
    return null;
  }).then((error) => {
    if (!error) {
      const why = removeSetupCodeFile(dataDir());
      if (why) console.error(`torca: could not delete the setup code file: ${why}`);
    }
    return error;
  });
}
