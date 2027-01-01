import type { NextRequest } from "next/server";

import { ProjectDetail } from "@/api-schema/v1";
import { ApiError, asOf, serve } from "@/api-schema/serve";
import { getSync } from "@/live/data";
import { getProjectDetail } from "@/live/data-held";

/** GET /api/app/v1/projects/{name} — one project (`name`, or `name@<Bridge id>` when two Bridges have it): facts, line, changes. */
export async function GET(_req: NextRequest, ctx: RouteContext<"/api/app/v1/projects/[name]">) {
  return serve(ProjectDetail, async () => {
    const id = decodeURIComponent((await ctx.params).name).slice(0, 200);
    const sync = await getSync();
    const d = await getProjectDetail(id, asOf(sync));
    if (!d) throw new ApiError(404, "not_found", "No such project in the copy.");
    return d;
  });
}
