"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { access } from "@/auth/access";
import { secureCookies } from "@/auth/address";
import { BRIDGE_COOKIE, ownBridge } from "@/auth/bridge";

/** Show one Bridge (`null` = all) and go to `to`, a page of this app. A view choice only: it changes nothing on a Bridge. */
export async function chooseBridge(id: string | null, to: string): Promise<void> {
  if (!(await access()).ok) redirect("/sign-in");
  const own = await ownBridge(id);
  const jar = await cookies();
  if (own) jar.set(BRIDGE_COOKIE, own, { httpOnly: true, sameSite: "lax", secure: secureCookies(), path: "/", maxAge: 365 * 86_400 });
  else jar.delete(BRIDGE_COOKIE);
  redirect(/^\/(?![/\\])/.test(to) ? to : "/");
}
