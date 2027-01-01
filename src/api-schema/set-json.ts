/** A group or release row of the copy → its v1 JSON. Plain relative imports: the database tests run it with Node. */
import type { SetRow } from "../db/sets.ts";
import type { TicketSetT } from "./v1.ts";

export function setJson(r: SetRow): TicketSetT {
  return {
    kind: r.kind,
    key: r.key,
    bridge_id: r.bridgeId,
    bridge: r.bridgeName,
    tickets: r.tickets,
    done: r.done,
    cancelled: r.cancelled,
    by_state: r.byState,
    cost_usd: r.costUsd,
    tickets_with_cost: r.ticketsWithCost,
    open_prs: r.openPrs,
    projects: r.projects,
    updated_at: r.updatedAt.toISOString(),
  };
}
