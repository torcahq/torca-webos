import type { NextRequest } from "next/server";

import { QueueDetail } from "@/api-schema/v1";
import { ApiError, asOf, serve } from "@/api-schema/serve";
import { getSync } from "@/live/data";
import { getNeedsYou, getOpenTickets, getQueue, getQueueStats, queueJson } from "@/live/data-queues";

/** GET /api/app/v1/queues/{id} — one queue by its id, its name or an earlier name that still finds it. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/app/v1/queues/[id]">) {
  return serve(QueueDetail, async () => {
    const id = decodeURIComponent((await ctx.params).id).slice(0, 200);
    const [sync, found] = await Promise.all([getSync(), getQueue(id)]);
    if (!found) throw new ApiError(404, "not_found", "No such queue in the copy.");
    const ref = { bridgeId: found.queue.bridgeId, id: found.queue.id };
    const [stats, needs, open] = await Promise.all([getQueueStats([ref]), getNeedsYou(ref), getOpenTickets(ref)]);
    const st = stats.get(`${ref.bridgeId}/${ref.id}`);
    return {
      as_of: asOf(sync),
      queue: queueJson(found.queue, found.page),
      summary: {
        about: st?.about ?? null,
        by_state: st?.byState ?? {},
        last_change: st?.lastChange ? st.lastChange.toISOString() : null,
        needs: needs.map((t) => ({ id: t.id, title: t.title, state: t.state })),
        open: open.map((t) => ({ id: t.id, title: t.title, state: t.state, project: t.project, updated_at: t.updatedAt.toISOString() })),
      },
    };
  });
}
