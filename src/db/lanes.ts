/**
 * Reads for "Next to start, by queue": the same stored plan as the line (`plan_tickets`
 * with the tickets still ready), nothing new from the Bridge. Every query starts with `ws.of(…)`: only this workspace's
 * rows. Each list is bounded: the first places per Bridge, counts grouped by queue and code, a queue's tickets per
 * project (the first few each).
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { asc, count, eq, inArray, isNotNull, sql } from "drizzle-orm";

import { planTickets, tickets } from "./schema.ts";
import type { Workspace } from "./workspace.ts";
import { READY_STATES, waitsForMachine } from "./queues.ts";

const joinPlan = (ws: Workspace) => ws.of(planTickets, ws.sameBridge(planTickets, tickets), eq(planTickets.ticketId, tickets.id));

/** The first `places` planned tickets of each Bridge that are still ready, with their rank (1 = first) on that Bridge. */
export async function laneTickets(ws: Workspace, places = 12) {
  const ranked = ws.db
    .select({
      bridgeId: planTickets.bridgeId, id: planTickets.ticketId, title: tickets.title, queue: tickets.queue, position: sql<number>`${planTickets.position}`.as("position"), startsAt: planTickets.startsAt,
      rank: sql<number>`row_number() over (partition by ${planTickets.bridgeId} order by ${planTickets.position}, ${planTickets.ticketId})`.mapWith(Number).as("rank"),
    })
    .from(planTickets)
    .innerJoin(tickets, ws.of(tickets, ws.sameBridge(tickets, planTickets), eq(tickets.id, planTickets.ticketId)))
    .where(ws.of(planTickets, isNotNull(planTickets.position), inArray(tickets.state, READY_STATES)))
    .as("ranked");
  return ws.db.select().from(ranked).where(sql`${ranked.rank} <= ${places}`).orderBy(ranked.bridgeId, ranked.rank).limit(places * 50);
}

/** Tickets handed out whose run has no machine yet, oldest first (bounded): they start next, before the planned places. */
export async function laneWaiting(ws: Workspace) {
  return ws.db
    .select({ bridgeId: tickets.bridgeId, id: tickets.id, title: tickets.title, queue: tickets.queue })
    .from(tickets)
    .where(ws.of(tickets, waitsForMachine(ws)))
    .orderBy(asc(tickets.updatedAt), asc(tickets.bridgeId), asc(tickets.id))
    .limit(500);
}

/**
 * The ready tickets of each queue of each Bridge: how many the plan places, and the others grouped by the plan's code
 * (null: no code, or a ticket the plan does not name), each group with one of its reasons as the Bridge wrote it.
 */
export async function laneCounts(ws: Workspace) {
  const inLine = sql<boolean>`(${planTickets.position} is not null)`;
  const code = sql<string | null>`case when ${planTickets.position} is null then ${planTickets.code} end`;
  const rows = await ws.db
    .select({ bridgeId: tickets.bridgeId, queue: tickets.queue, code, inLine, n: count(), reason: sql<string | null>`min(${planTickets.reason})` })
    .from(tickets)
    .leftJoin(planTickets, joinPlan(ws))
    .where(ws.of(tickets, inArray(tickets.state, READY_STATES)))
    .groupBy(tickets.bridgeId, tickets.queue, code, inLine)
    .limit(5000);
  return rows.map((r) => ({ ...r, inLine: Boolean(r.inLine) }));
}
