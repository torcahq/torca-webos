import type { NextRequest } from "next/server";

import { RunLog } from "@/api-schema/v1";
import { ApiError, intParam, param, serve, uuidParam } from "@/api-schema/serve";
import { withWorkspace } from "@/db/workspace";
import { readRunLog } from "@/server/run-log";

/**
 * GET /api/app/v1/runs/{job_key}/log?after=<offset> — the run's live log (contiguous lines from the chunks the Bridge
 * sent); without `after`, its last lines; `before=<n>` the 5,000 held lines before line n (Load earlier). Also renews the run's watch, so the Bridge keeps sending while this is polled.
 * `ticket=<id>` and `bridge=<id>` narrow which run may be named: the ticket screen passes its own ticket, so a run of
 * another ticket answers 404 and none of its lines are read.
 */
export async function GET(req: NextRequest, ctx: RouteContext<"/api/app/v1/runs/[key]/log">) {
  return serve(RunLog, async () => {
    const { key } = await ctx.params;
    const after = intParam(param(req, "after"), "after");
    const before = intParam(param(req, "before"), "before");
    const ticketId = intParam(param(req, "ticket"), "ticket");
    const bridgeId = uuidParam(param(req, "bridge"), "bridge");
    const log = await withWorkspace((ws) => readRunLog(ws, key, after, new Date(), { ticketId, bridgeId }, before));
    if (!log) throw new ApiError(404, "not_found", "No such run in the copy.");
    return log;
  });
}
