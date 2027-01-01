/** Reads the App API (src/app/api/app/v1) needs beyond src/live/data.ts. Same copy, same Drizzle client. */
import { and, eq, inArray, lt, sql } from "drizzle-orm";

import { ticketWithPr, eventCount, eventKeyOf as eventKeyOfRow, eventPage, runCount, type RunQuery } from "@/db/lists";
import { capped, encodeCursor } from "@/db/paging";
import { events, records, tickets } from "@/db/schema";
import { digestShown, readTicketText, type TicketText } from "@/db/ticket-text";
import { withWorkspace } from "@/db/workspace";

import type { Project } from "./data";

export type { EventRow } from "@/db/lists";

/** The ticket of this number; when several Bridges have it, always the same one, and its buttons name the Bridge. */
export async function getTicket(id: number) {
  const [row] = await withWorkspace(({ db, of }) => db.select(ticketWithPr).from(tickets).where(of(tickets, eq(tickets.id, id))).orderBy(tickets.bridgeId).limit(1));
  return row ?? null;
}

/**
 * What the ticket's page shows of it, for a request: its Bridge, state and `updated_at`, and the digest of its text
 * (src/db/ticket-text.ts, digestShown). The browser sends these back with a request; the server compares them with the
 * stored ones (src/server/requests.ts) and refuses when they differ.
 */
export async function getTicketShown(t: { id: number; bridgeId: string; title: string; state: string; updatedAt: Date }, text: TicketText) {
  const [rec] = await withWorkspace(({ db, of }) =>
    db.select({ title: sql<string | null>`${records.data}->>'title'`, digest: sql<string | null>`${records.data}->>'digest'` }).from(records).where(of(records, eq(records.bridgeId, t.bridgeId), eq(records.kind, "ticket"), eq(records.key, String(t.id)))).limit(1),
  );
  return { bridge_id: t.bridgeId, state: t.state, changed_at: t.updatedAt.toISOString(), digest: digestShown(t.title, text, rec ?? null) };
}

/** The text of one ticket already read (body and agent summary), in the workspace of the request. */
export const getTicketText = (t: { id: number; bridgeId: string }) => withWorkspace((ws) => readTicketText(ws, t));

/** Runs that match, counted up to 10,000. */
export const getRunCount = (o: RunQuery) => withWorkspace(async (ws) => capped(await runCount(ws, o)));

/**
 * Events, newest first, one page. `project` keeps events of that project's tickets; `kinds` keeps those kinds; `ticket`
 * one ticket's; `before` (older clients) keeps events strictly older than that time. A full page leaves out the events
 * that share its oldest time when others remain, so `next_before` = that time + 1 ms skips none of them.
 */
export async function getEventList(o: { project?: Project; kinds?: string[]; before?: Date; ticket?: number; cursor?: string; limit: number }) {
  return withWorkspace(async (ws) => {
    const where = and(o.kinds?.length ? inArray(events.kind, o.kinds) : undefined, o.before ? lt(events.ts, o.before) : undefined, o.ticket !== undefined ? eq(events.ticketId, o.ticket) : undefined);
    const q = { where, project: o.project };
    const [page, n] = await Promise.all([eventPage(ws, { ...q, cursor: o.cursor, limit: o.limit }), eventCount(ws, q)]);
    let nextBefore: Date | null = null;
    if (page.next && page.rows.length) {
      const last = page.rows[page.rows.length - 1].ts.getTime();
      const kept = page.rows.filter((e) => e.ts.getTime() !== last);
      if (kept.length) {
        page.rows = kept;
        page.next = encodeCursor({ list: "events", dir: "after", key: eventKeyOfRow(kept[kept.length - 1]), since: page.since });
        nextBefore = new Date(last + 1);
      } else nextBefore = new Date(last);
    }
    return { page, matching: capped(n), nextBefore };
  });
}
