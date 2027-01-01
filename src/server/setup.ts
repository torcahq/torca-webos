/**
 * First-run setup: whether it is done, and what the "wait for data" screen shows. "Setup is done" is one key in the
 * workspace's `settings` JSON, set with a merge so saving other settings never loses it (and it never resets them).
 *
 * No Next.js imports: tests run this file directly with Node.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema.ts";
import type { BridgeProgress } from "../live/wait-step.ts";
import { live, requireAdmin, type Who } from "./bridges.ts";

type Db = NodePgDatabase<typeof schema>;
const { bridges, connectionTokens, hosts, tickets, workspaces } = schema;

export const SETUP_DONE_KEY = "setupDone";

/**
 * "hello" once the newest token was used: `torca web connect` says hello and bye at once, so `connected` alone would miss it.
 * A Bridge that was here before with an older token has to connect again.
 */
export function progressOf(b: { connected: boolean; tokenUsed: boolean }, tickets: number, machines: number): BridgeProgress {
  return { state: tickets + machines > 0 ? "data" : b.connected || b.tokenUsed ? "hello" : "nothing", tickets, machines };
}

/** The state of one Bridge of this workspace, or null when it is not one of theirs. */
export async function bridgeProgress(d: Db, orgId: string, bridgeId: string): Promise<BridgeProgress | null> {
  if (!/^[0-9a-f-]{36}$/i.test(bridgeId)) return null;
  const [b] = await d.select({ connected: bridges.connected }).from(bridges).where(and(eq(bridges.id, bridgeId), eq(bridges.orgId, orgId))).limit(1);
  if (!b) return null;
  const [[t], [h], [token]] = await Promise.all([
    d.select({ n: sql<number>`count(*)::int` }).from(tickets).where(and(eq(tickets.orgId, orgId), eq(tickets.bridgeId, bridgeId))),
    d.select({ n: sql<number>`count(*)::int` }).from(hosts).where(and(eq(hosts.orgId, orgId), eq(hosts.bridgeId, bridgeId))),
    d
      .select({ firstUsedAt: connectionTokens.firstUsedAt })
      .from(connectionTokens)
      .where(and(eq(connectionTokens.orgId, orgId), eq(connectionTokens.bridgeId, bridgeId), live(new Date())))
      .orderBy(desc(connectionTokens.createdAt))
      .limit(1),
  ]);
  return progressOf({ connected: b.connected, tokenUsed: !!token?.firstUsedAt }, t.n, h.n);
}

/** Sets the done key. A merge in one statement: the other settings are not read or rewritten. */
export async function markSetupDone(d: Db, orgId: string): Promise<void> {
  await d
    .update(workspaces)
    .set({ settings: sql`${workspaces.settings} || ${JSON.stringify({ [SETUP_DONE_KEY]: true })}::jsonb` })
    .where(eq(workspaces.id, orgId));
}

/** Done: the key is set, or the installation already has an account and a Bridge with data. */
export async function isSetupDone(d: Db, orgId: string): Promise<boolean> {
  const r = await d.execute<{ done: boolean }>(sql`
    select (
      coalesce((select (settings ->> ${SETUP_DONE_KEY}) = 'true' from workspaces where id = ${orgId}), false)
      or (
        exists (select 1 from users)
        and exists (
          select 1 from bridges b where b.org_id = ${orgId}
            and (exists (select 1 from tickets t where t.org_id = b.org_id and t.bridge_id = b.id)
              or exists (select 1 from hosts h where h.org_id = b.org_id and h.bridge_id = b.id))
        )
      )
    ) as done`);
  return r.rows[0]?.done === true;
}

export type SetupPage = "address" | "connect" | "wait";

/** Where a setup page sends an admin once setup is done; null: show the page. */
export const afterDone = (page: SetupPage, done: boolean): string | null => (!done ? null : page === "address" ? "/settings/general" : "/settings/bridges");

/** The two setup actions behind the wait screen, with the caller passed in. Admin only; the workspace comes from the session. */
export function setupActions(deps: { who: () => Promise<Who>; db: () => Db }) {
  return {
    /** The state of a Bridge. Data arriving marks setup done. Null: not a Bridge of this workspace. */
    async check(bridgeId: unknown): Promise<BridgeProgress | null> {
      const { d, orgId } = await requireAdmin(deps);
      const p = typeof bridgeId === "string" ? await bridgeProgress(d, orgId, bridgeId) : null;
      if (p?.state === "data") await markSetupDone(d, orgId);
      return p;
    },
    /** "Go to Live now" and "I'll do this later". */
    async finish(): Promise<void> {
      const { d, orgId } = await requireAdmin(deps);
      await markSetupDone(d, orgId);
    },
  };
}
