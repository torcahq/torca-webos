import type { NextRequest } from "next/server";

import { RequestOptions, RequestViews } from "@/api-schema/v1";
import { ApiError, param, serve, serveAct, uuidParam } from "@/api-schema/serve";
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { askRequest, requestOptions, RequestRefused, requestViews } from "@/server/requests";

/**
 * GET /api/app/v1/requests?bridge=<id> — what the caller may ask of that Bridge (RequestOptions).
 * GET /api/app/v1/requests?ids=<id,id,…> — the state of these requests (at most 20), this workspace's only.
 * POST /api/app/v1/requests `{ bridge, name, args, shown }` — check, sign and store one request (src/server/requests.ts).
 */
export async function GET(req: NextRequest) {
  const ids = param(req, "ids");
  if (ids !== undefined)
    return serve(RequestViews, async () => ({ requests: await requestViews(db(), await whoAmI(), await currentWorkspaceId(), ids.split(",").slice(0, 20)) }));
  return serve(RequestOptions, async () => {
    const bridge = uuidParam(param(req, "bridge"), "bridge");
    if (!bridge) throw new ApiError(400, "bad_request", "bridge is required");
    try {
      return await requestOptions(db(), await whoAmI(), await currentWorkspaceId(), bridge);
    } catch (e) {
      if (e instanceof RequestRefused) throw new ApiError(404, "not_found", e.message);
      throw e;
    }
  });
}

export async function POST(req: Request) {
  return serveAct(req, async (b) =>
    askRequest(db(), await whoAmI(), await currentWorkspaceId(), { bridgeId: typeof b.bridge === "string" ? b.bridge : "", name: b.name, args: b.args, shown: b.shown }, new Date()),
  );
}
