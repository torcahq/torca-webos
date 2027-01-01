/**
 * The Bridge chosen in the top bar. A cookie holds its id; it counts only while that Bridge belongs to the current
 * workspace, so a copied, old or made-up value shows every Bridge of the caller's own workspace and nothing else.
 */
import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { cache } from "react";

import { db } from "@/db/client";
import { bridges } from "@/db/schema";

import { currentWorkspace } from "./workspace";

export const BRIDGE_COOKIE = "torca_bridge";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The id when it is a Bridge of the current workspace, else null. */
export async function ownBridge(id: string | null | undefined): Promise<string | null> {
  if (!id || !UUID.test(id)) return null;
  const orgId = await currentWorkspace();
  if (!orgId) return null;
  const [b] = await db().select({ id: bridges.id }).from(bridges).where(and(eq(bridges.orgId, orgId), eq(bridges.id, id))).limit(1);
  return b?.id ?? null;
}

/** The chosen Bridge, null = all. Once per request. */
export const chosenBridge = cache(async (): Promise<string | null> => ownBridge((await cookies()).get(BRIDGE_COOKIE)?.value));
