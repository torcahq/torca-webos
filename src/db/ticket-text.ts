/**
 * The text of one ticket (`ticket_text` record: the body and the agent's summary). Read only for one ticket at a time,
 * by the ticket page and GET /api/app/v1/tickets/{id}; lists never call this, so they never load a body.
 *
 * Scope: the record is read with the ticket's own Bridge and the workspace (`ws.of`), the same two
 * columns every copied table is read with, so one tenant can never read another's text. When the Bridge said in `hello`
 * that it does not share tickets (`policy.share` without "tickets"), nothing is returned, even if an older copy of
 * the record is still stored.
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { eq } from "drizzle-orm";

import { ingestState, records } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

export type TicketText = {
  /** false: the Bridge does not share ticket text (nothing was read) */
  shared: boolean;
  /** null: the Bridge has not sent this ticket's text */
  body: string | null;
  /** null: the Bridge sent no summary (or no text at all) */
  summary: string | null;
  /** the digest the Bridge sent with this very text */
  digest: string | null;
};

/**
 * The digest an approval of this page may carry: of the text the page shows, never of a newer one. Title, text and
 * digest come from separate reads of records that can change in between, so without a match there is none and
 * Approve is off until the page has read again. A Bridge that shares no texts gives none either.
 */
export function digestShown(title: string, text: TicketText, rec: { title: unknown; digest: unknown } | null): string | null {
  if (!rec || typeof rec.digest !== "string" || rec.title !== title) return null;
  return text.shared && text.digest === rec.digest ? rec.digest : null;
}

const str = (v: unknown) => (typeof v === "string" ? v : null);

export async function readTicketText(ws: Workspace, ticket: { id: number; bridgeId: string }): Promise<TicketText> {
  const { db, of } = ws;
  const [[st], [rec]] = await Promise.all([
    db.select({ share: ingestState.share }).from(ingestState).where(of(ingestState, eq(ingestState.bridgeId, ticket.bridgeId))),
    db
      .select({ data: records.data })
      .from(records)
      .where(of(records, eq(records.bridgeId, ticket.bridgeId), eq(records.kind, "ticket_text"), eq(records.key, String(ticket.id))))
      .limit(1),
  ]);
  // null share = the Bridge did not say (same reading as logs, src/server/run-log.ts)
  if (Array.isArray(st?.share) && !st.share.includes("tickets")) return { shared: false, body: null, summary: null, digest: null };
  if (!rec) return { shared: true, body: null, summary: null, digest: null };
  const summary = str(rec.data.summary_md);
  return { shared: true, body: str(rec.data.body) ?? "", summary: summary?.trim() ? summary : null, digest: str(rec.data.digest) };
}
