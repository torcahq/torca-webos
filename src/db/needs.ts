/**
 * "Needs you": the blocked and held tickets of the signed-in workspace, one page at a time (Overview). Blocked first,
 * then held; newest change first inside each; (bridge, id) breaks ties, so a ticket is on exactly one page. The
 * database counts and slices (limit and offset): the list is never loaded whole. Plain relative imports only: the
 * database tests run this file with Node.
 */
import { desc, eq, inArray, sql } from "drizzle-orm";

import { DEFAULT_PAGE_SIZE, pageOf, pageWindow, sizeOf, type PageWindow } from "./needs-window.ts";
import { tickets } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

/** Ticket states that need a person (SPEC §5.1b: held waits for approval). */
export const NEEDS_YOU = ["blocked", "held"];

/** Blocked before held, newest change first, then the ticket's key. */
export const NEEDS_ORDER = [sql`(${tickets.state} = 'blocked') desc`, desc(tickets.updatedAt), desc(tickets.bridgeId), desc(tickets.id)] as const;

export const needsCols = {
  bridgeId: tickets.bridgeId,
  id: tickets.id,
  state: tickets.state,
  title: tickets.title,
  project: tickets.project,
  updatedAt: tickets.updatedAt,
};
export type NeedsRow = { bridgeId: string; id: number; state: string; title: string; project: string; updatedAt: Date };

export type NeedsPage = PageWindow & { rows: NeedsRow[]; blocked: number; held: number; total: number };

/**
 * One page. `page` and `size` are re-checked here (a size outside 10/25/50 is the default, a page that is not a whole
 * number is page 1, a page past the end is the last page), so no caller can ask for more than 50 rows or an offset the
 * data does not have. Every query starts with `ws.of(tickets, …)`: only this workspace's rows.
 */
export async function needsPage(ws: Workspace, o: { project?: string; page?: unknown; size?: unknown }): Promise<NeedsPage> {
  const size = sizeOf(o.size) ?? DEFAULT_PAGE_SIZE;
  const where = ws.of(tickets, inArray(tickets.state, NEEDS_YOU), o.project ? eq(tickets.project, o.project) : undefined);
  const [c] = await ws.db
    .select({
      blocked: sql<number>`count(*) filter (where ${tickets.state} = 'blocked')`.mapWith(Number),
      held: sql<number>`count(*) filter (where ${tickets.state} = 'held')`.mapWith(Number),
    })
    .from(tickets)
    .where(where);
  const total = c.blocked + c.held;
  const w = pageWindow(total, pageOf(o.page), size);
  const rows = total ? await ws.db.select(needsCols).from(tickets).where(where).orderBy(...NEEDS_ORDER).limit(w.limit).offset(w.offset) : [];
  return { ...w, rows, blocked: c.blocked, held: c.held, total };
}
