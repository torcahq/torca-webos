/** Reads for the ticket detail and Activity screens. */
import { and, desc, eq, inArray, like, or, sql } from "drizzle-orm";

import { eventCount, eventPage, runCount, runPage } from "@/db/lists";
import { capped, PAGE_MAX, tryPage } from "@/db/paging";
import { events, tickets } from "@/db/schema";
import { readTicketText } from "@/db/ticket-text";
import { withWorkspace } from "@/db/workspace";

import type { Project } from "./data";

export type { EventRow } from "@/db/lists";

/* ---------- ticket detail ---------- */

export async function getTicket(id: number, o: { runsCursor?: string; historyCursor?: string } = {}) {
  return withWorkspace(async (ws) => {
  const { db, of } = ws;
  const [ticket] = await db.select().from(tickets).where(of(tickets, eq(tickets.id, id))).orderBy(tickets.bridgeId).limit(1);
  if (!ticket) return null;
  const runQ = { bridge: ticket.bridgeId, ticket: id };
  // flags, comments and state changes of the ticket, newest first
  const historyQ = { where: and(eq(events.bridgeId, ticket.bridgeId), eq(events.ticketId, id), inArray(events.kind, ["flag", "comment", "state"])) };
  const [after, runs, runsTotal, history, historyTotal, [branchEvent], text] = await Promise.all([
    ticket.afterIds.length
      ? db.select({ id: tickets.id, state: tickets.state, title: tickets.title }).from(tickets).where(of(tickets, eq(tickets.bridgeId, ticket.bridgeId), inArray(tickets.id, ticket.afterIds)))
      : Promise.resolve([]),
    tryPage(runPage(ws, { ...runQ, cursor: o.runsCursor, limit: PAGE_MAX })),
    runCount(ws, runQ),
    tryPage(eventPage(ws, { ...historyQ, cursor: o.historyCursor, limit: PAGE_MAX })),
    eventCount(ws, historyQ),
    // torca tickets drops the branch once a ticket is done; its events still name it
    db
      .select({ branch: sql<string>`${events.data}->>'branch'` })
      .from(events)
      .where(of(events, eq(events.bridgeId, ticket.bridgeId), eq(events.ticketId, id), sql`${events.data}->>'branch' is not null`))
      .orderBy(desc(events.ts))
      .limit(1),
    readTicketText(ws, ticket),
  ]);
  return { ticket, text, after, runs, runsTotal: capped(runsTotal), history, historyTotal: capped(historyTotal), branch: ticket.branch ?? branchEvent?.branch ?? null };
  });
}

/* ---------- activity ---------- */

export const PAGE_SIZE = 100;

const groups = {
  runs: or(like(events.kind, "item.%"), like(events.kind, "job.%")),
  tickets: inArray(events.kind, ["state", "comment", "flag", "link", "claim", "release"]),
  landing: or(like(events.kind, "landing.%"), like(events.kind, "reconcile.%")),
  watch: like(events.kind, "watch.%"),
};
export type Group = keyof typeof groups;
export const isGroup = (g: string | undefined): g is Group => !!g && Object.hasOwn(groups, g);

/** One page of the feed, newest first (keyset on time, Bridge, source, id: no event is skipped or shown twice). */
export async function getFeed({ group, project, cursor }: { group?: Group; project?: Project; cursor?: string }) {
  return withWorkspace(async (ws) => {
    const q = { where: group ? groups[group] : undefined, project };
    const [page, n] = await Promise.all([eventPage(ws, { ...q, cursor, limit: PAGE_MAX }), eventCount(ws, q)]);
    return { page, total: capped(n) };
  });
}
