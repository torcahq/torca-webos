/**
 * Who is asking. Checked in two places that no address can get round: LiveShell (every page) and serve() / serveAct()
 * (every API route); Server Actions check it again. The proxy's redirect to the sign-in page is only the first line.
 */
import { headers } from "next/headers";
import { cache } from "react";

import type { Role } from "@/server/bridges";

import { auth } from "./auth";

export type Me = { id: string; userName: string; name: string; role: Role };
export type Access = { ok: true; me: Me } | { ok: false };

/** The signed-in user, read from the database once per request. */
export const access = cache(async (): Promise<Access> => {
  const s = await auth().api.getSession({ headers: await headers() });
  if (!s) return { ok: false };
  const u = s.user;
  return { ok: true, me: { id: u.id, userName: u.displayUsername || u.username || u.name, name: u.name, role: u.role === "admin" ? "admin" : "member" } };
});
