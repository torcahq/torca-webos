import type { NextRequest } from "next/server";

import { TicketDetail } from "@/api-schema/v1";
import { ApiError, asOf, eventJson, intParam, runJson, serve, ticketJson } from "@/api-schema/serve";
import { PAGE_MAX } from "@/db/paging";
import { getRunPage, getSync } from "@/live/data";
import { getEventList, getRunCount, getTicket, getTicketShown, getTicketText } from "@/live/data-api";
import { getTicketPlace } from "@/live/data-queues";

/**
 * GET /api/app/v1/tickets/{id} — one ticket with its latest 100 runs and 100 events, and how many there are in all;
 * page through all of them with /runs?ticket= and /events?ticket=.
 * Also the ticket's text (`body`, `summary_md`): read for this one ticket only, scoped to its Bridge and the workspace.
 */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/app/v1/tickets/[id]">) {
  return serve(TicketDetail, async () => {
    const id = intParam((await ctx.params).id, "id")!;
    const [sync, ticket, runPage, runsTotal, events] = await Promise.all([
      getSync(),
      getTicket(id),
      getRunPage({ ticket: id, limit: PAGE_MAX }),
      getRunCount({ ticket: id }),
      getEventList({ ticket: id, limit: PAGE_MAX }),
    ]);
    if (!ticket) throw new ApiError(404, "not_found", `No ticket #${id} in the copy.`);
    const [text, place] = await Promise.all([getTicketText(ticket), getTicketPlace(ticket)]);
    const shown = await getTicketShown(ticket, text);
    return {
      as_of: asOf(sync),
      ticket: ticketJson(ticket),
      runs: runPage.rows.map(runJson),
      events: events.page.rows.map(eventJson),
      runs_total: runsTotal.n,
      events_total: events.matching.n,
      text_shared: text.shared,
      body: text.body,
      summary_md: text.summary,
      queue: place.queue,
      shown,
      place: place.plan && place.planAt
        ? { position: place.plan.position, likely_host: place.plan.likelyHost, starts_at: place.plan.startsAt?.toISOString() ?? null, reason: place.plan.reason, plan_at: place.planAt.toISOString(), plan_old: place.planOld }
        : null,
    };
  });
}
