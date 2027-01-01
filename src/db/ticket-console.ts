/**
 * The runs whose console the ticket screen may show: this ticket's runs on its own Bridge, newest first, at most
 * TICKET_RUNS_MAX. Nothing else is offered, so the screen never has another ticket's run to read. The run record's
 * number is read as a number or not at all (the Bridge sent it).
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { and, desc, eq, sql } from "drizzle-orm";

import { records, runs } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

export const TICKET_RUNS_MAX = 20;

export type TicketRun = { jobKey: string; bridgeId: string; number: number | null; state: string; host: string | null; started: Date | null; durationS: number | null };

export async function readTicketRuns(ws: Workspace, ticketId: number, bridgeId: string): Promise<TicketRun[]> {
  const rows = await ws.db
    .select({ jobKey: runs.jobKey, bridgeId: runs.bridgeId, number: sql<unknown>`${records.data}->'run_number'`, state: runs.state, host: runs.host, started: runs.started, durationS: runs.durationS })
    .from(runs)
    .leftJoin(records, and(eq(records.bridgeId, runs.bridgeId), eq(records.orgId, runs.orgId), eq(records.kind, "run"), eq(records.key, runs.jobKey)))
    .where(ws.of(runs, eq(runs.bridgeId, bridgeId), eq(runs.ticketId, ticketId)))
    .orderBy(desc(sql`coalesce(${runs.started}, ${runs.seenAt})`), desc(runs.jobKey))
    .limit(TICKET_RUNS_MAX);
  return rows.map((r) => ({ ...r, number: typeof r.number === "number" && Number.isSafeInteger(r.number) && r.number > 0 ? r.number : null }));
}

export { pickRun } from "../live/pick-run.ts";
