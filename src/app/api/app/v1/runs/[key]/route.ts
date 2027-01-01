import type { NextRequest } from "next/server";

import { RunDetail } from "@/api-schema/v1";
import { ApiError, asOf, runJson, serve, ticketJson } from "@/api-schema/serve";
import { getRun, getSync } from "@/live/data";

/** GET /api/app/v1/runs/{job_key} — one run with its ticket, the ticket's attempts and the copied log lines. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/app/v1/runs/[key]">) {
  return serve(RunDetail, async () => {
    const { key } = await ctx.params;
    const [sync, data] = await Promise.all([getSync(), getRun(key)]);
    if (!data) throw new ApiError(404, "not_found", "No such run in the copy.");
    return {
      as_of: asOf(sync),
      run: runJson(data.run),
      ticket: data.ticket ? ticketJson(data.ticket) : null,
      attempts: data.siblings.map((s) => ({ job_key: s.jobKey, state: s.state, started_at: s.started ? s.started.toISOString() : null })),
      log: {
        fetched_at: data.logInfo ? data.logInfo.fetchedAt.toISOString() : null,
        final: data.logInfo?.final ?? false,
        host_log_path: data.logInfo?.hostLogPath ?? null,
        lines: data.lines.map((l) => ({ n: l.n, ts: l.ts.toISOString(), level: l.level, message: l.message })),
      },
    };
  });
}
