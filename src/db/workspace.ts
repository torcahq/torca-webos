/**
 * The one way the app reads copied data: every query runs inside `withWorkspace()` and filters with `ws.of(table)`,
 * so it only ever sees one workspace's rows, and the Bridge chosen in the top bar narrows every screen at once.
 *
 * Plain relative imports only: tests run this file directly with Node and always pass a workspace id, so the login side
 * is only loaded inside the app.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { db as appDb, type Db } from "./client.ts";

type Owned = { orgId: AnyPgColumn; bridgeId: AnyPgColumn };

export type Workspace = {
  id: string;
  /** the Bridge chosen in the top bar; undefined = every Bridge of the workspace */
  bridge?: string;
  db: Db;
  /** `org_id = <this workspace>` (and the chosen Bridge) for a copied table, and-ed with any further conditions */
  of: (table: Owned, ...more: (SQL | undefined)[]) => SQL;
  /** the chosen Bridge as a condition for hand-written SQL (`and bridge_id = …`), empty when none is chosen */
  andBridge: (column: SQL) => SQL;
  /** the join condition between two copied tables: same Bridge (ids are only unique within one Bridge) */
  sameBridge: (a: Owned, b: Owned) => SQL;
};

/** The workspace of the current request ; throws when nobody is signed in. */
export async function currentWorkspaceId(): Promise<string> {
  return (await import("../auth/workspace.ts")).currentWorkspaceId();
}

export function workspace(id: string, d: Db = appDb(), bridge?: string): Workspace {
  return {
    id,
    bridge,
    db: d,
    of: (table, ...more) => and(eq(table.orgId, id), bridge ? eq(table.bridgeId, bridge) : undefined, ...more) as SQL,
    andBridge: (column) => (bridge ? sql`and ${column} = ${bridge}::uuid` : sql``),
    sameBridge: (a, b) => eq(a.bridgeId, b.bridgeId),
  };
}

/**
 * Run `fn` with the current workspace's scope. Every read of copied data goes through here, so the Bridge chosen in the
 * top bar narrows every screen at once. A caller that names the workspace itself (tests) gets every Bridge.
 */
export async function withWorkspace<T>(fn: (ws: Workspace) => Promise<T>, id?: string, d?: Db): Promise<T> {
  if (id) return fn(workspace(id, d));
  const { chosenBridge } = await import("../auth/bridge.ts");
  return fn(workspace(await currentWorkspaceId(), d, (await chosenBridge()) ?? undefined));
}
