"use server";
/** Accounts, changed by an admin. Each action checks on the server who is asking; better-auth checks the role once more. */
import { refresh } from "next/cache";
import { headers } from "next/headers";

import { auth } from "@/auth/auth";
import { placeholderEmail, refusePassword, refuseUserId } from "@/auth/rules";
import { whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { RefusedError, requireAdmin, type Role } from "@/server/bridges";

export type UserResult = { ok: true } | { ok: false; error: string };

async function run(what: string, f: (h: Headers, me: string) => Promise<string | null>): Promise<UserResult> {
  try {
    const { userId } = await requireAdmin({ who: whoAmI, db });
    const error = await f(await headers(), userId);
    if (error) return { ok: false, error };
    refresh();
    return { ok: true };
  } catch (e) {
    if (e instanceof RefusedError) return { ok: false, error: e.message };
    const code = (e as { body?: { code?: string } }).body?.code ?? "";
    if (/ALREADY/.test(code)) return { ok: false, error: "There is already a user with this ID." };
    console.error(`users: ${what} failed:`, code || (e instanceof Error ? e.name : "error"));
    return { ok: false, error: "That did not work. Try again." };
  }
}

const roleOf = (r: unknown): Role => (r === "admin" ? "admin" : "member");

export async function addUser(username: string, password: string, role: Role): Promise<UserResult> {
  return run("add", async (h) => {
    const bad = refuseUserId(username) ?? refusePassword(password);
    if (bad) return bad;
    await auth().api.createUser({ headers: h, body: { email: placeholderEmail(username), name: username, password, role: roleOf(role), data: { username, displayUsername: username } } });
    return null;
  });
}

/** A new password from an admin. Every session of that user ends. */
export async function resetPassword(id: string, password: string): Promise<UserResult> {
  return run("reset password", async (h) => {
    const bad = refusePassword(password);
    if (bad) return bad;
    await auth().api.setUserPassword({ headers: h, body: { userId: String(id), newPassword: password } });
    await auth().api.revokeUserSessions({ headers: h, body: { userId: String(id) } });
    return null;
  });
}

/** Never one's own role, so an admin always remains. */
export async function setRole(id: string, role: Role): Promise<UserResult> {
  return run("set role", async (h, me) => {
    if (id === me) return "You cannot change your own role. Ask another admin.";
    await auth().api.setRole({ headers: h, body: { userId: String(id), role: roleOf(role) } });
    return null;
  });
}

export async function removeUser(id: string): Promise<UserResult> {
  return run("remove", async (h, me) => {
    if (id === me) return "You cannot remove yourself. Ask another admin.";
    await auth().api.removeUser({ headers: h, body: { userId: String(id) } });
    return null;
  });
}
