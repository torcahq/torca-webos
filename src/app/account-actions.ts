"use server";
/** Signing in and out, the first account, and one's own password. Tries are limited (src/auth/tries.ts). */
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { access } from "@/auth/access";
import { secureCookies } from "@/auth/address";
import { auth } from "@/auth/auth";
import { createFirstAdmin, WRONG_CODE } from "@/auth/first-admin";
import { isKnown, KNOWN_COOKIE, knownMark } from "@/auth/known";
import { refusePassword } from "@/auth/rules";
import { TOO_MANY, tries } from "@/auth/tries";

export type Answer = { error: string; wrongCode?: boolean } | null;
const text = (f: FormData, k: string) => (typeof f.get(k) === "string" ? (f.get(k) as string) : "");
/** better-auth's own refusals carry a status below 500; anything else is a fault and is logged. */
const refused = (e: unknown) => {
  const s = (e as { statusCode?: number }).statusCode;
  return typeof s === "number" && s < 500;
};

export async function signIn(_: Answer, form: FormData): Promise<Answer> {
  const username = text(form, "user").trim();
  const jar = await cookies();
  const secret = process.env.AUTH_SECRET ?? "";
  const key = `${isKnown(username, jar.get(KNOWN_COOKIE)?.value, secret) ? "known" : "in"}:${username}`;
  const turn = tries().begin(key);
  if (!turn.ok) return { error: TOO_MANY };
  if (turn.waitMs) await new Promise((r) => setTimeout(r, turn.waitMs));
  try {
    await auth().api.signInUsername({ body: { username, password: text(form, "password") }, headers: await headers() });
  } catch (e) {
    if (refused(e)) return { error: "That user ID and password do not match." };
    console.error("sign-in failed:", e instanceof Error ? e.message : "error");
    return { error: "Signing in did not work. Is the database running?" };
  }
  tries().clear(key);
  jar.set(KNOWN_COOKIE, knownMark(username, secret), { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: "/sign-in", maxAge: 365 * 86_400 });
  redirect("/");
}

export async function signOut(): Promise<void> {
  await auth().api.signOut({ headers: await headers() });
  redirect("/sign-in");
}

/** The setup code has 60 random bits, so guessing it needs no limit. */
export async function setUp(_: Answer, form: FormData): Promise<Answer> {
  const username = text(form, "user").trim();
  const password = text(form, "password");
  const error = await createFirstAdmin({ code: text(form, "code"), username, password });
  if (error) return { error, wrongCode: error === WRONG_CODE };
  await auth().api.signInUsername({ body: { username, password }, headers: await headers() });
  redirect("/setup/address");
}

export async function changePassword(_: Answer, form: FormData): Promise<Answer> {
  const a = await access();
  if (!a.ok) redirect("/sign-in");
  const next = text(form, "next");
  const bad = refusePassword(next);
  if (bad) return { error: bad };
  if (!tries().begin(`pw:${a.me.id}`).ok) return { error: TOO_MANY };
  try {
    await auth().api.changePassword({ body: { currentPassword: text(form, "password"), newPassword: next, revokeOtherSessions: true }, headers: await headers() });
  } catch (e) {
    if (refused(e)) return { error: "The current password is not right." };
    console.error("password change failed:", e instanceof Error ? e.message : "error");
    return { error: "That did not work. Try again." };
  }
  // the change made a new session: only a new request carries its cookie, this one still holds the ended session
  redirect("/settings/account?changed=1");
}
