/** The Bridges of a workspace with the age of their copy, for the top bar's Bridge menu. Plain relative imports: tests run it with Node. */
import { and, asc, eq } from "drizzle-orm";

import type { Db } from "./client.ts";
import { bridges, syncState } from "./schema.ts";

export type BridgeChoice = { id: string; name: string; state: "live" | "offline" | "waiting"; note: string };

export const bridgeCopies = (d: Db, orgId: string) =>
  d
    .select({ id: bridges.id, name: bridges.name, syncedAt: syncState.syncedAt, lastError: syncState.lastError })
    .from(bridges)
    .leftJoin(syncState, and(eq(syncState.orgId, bridges.orgId), eq(syncState.bridgeId, bridges.id)))
    .where(eq(bridges.orgId, orgId))
    .orderBy(asc(bridges.name));

const age = (s: number) => (s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 172_800 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86_400)} d`);

/** Same rule as the top bar: no copy yet = waiting; a failed or too old copy = offline. */
export function copyState(r: { syncedAt: Date | null; lastError: string | null }, staleS: number, now: Date): Pick<BridgeChoice, "state" | "note"> {
  if (!r.syncedAt || r.syncedAt.getTime() <= 0) return { state: "waiting", note: "nothing sent yet" };
  const s = Math.max(0, Math.round((now.getTime() - r.syncedAt.getTime()) / 1000));
  return r.lastError || s > staleS ? { state: "offline", note: `offline · last copy ${age(s)} ago` } : { state: "live", note: `live · ${age(s)} ago` };
}
