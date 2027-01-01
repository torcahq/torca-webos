import { serveAct } from "@/api-schema/serve";
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { undoRequest } from "@/server/requests";

/**
 * POST /api/app/v1/requests/{id}/undo `{ digests? }` — undo one of the caller's requests: before it went out it is
 * never sent; once done, the reverse is asked (each step checked like any request). `digests`: for undoing a hold,
 * the digest of each ticket's text the page shows now.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/app/v1/requests/[id]/undo">) {
  const { id } = await ctx.params;
  return serveAct(req, async (b) =>
    undoRequest(db(), await whoAmI(), await currentWorkspaceId(), id, new Date(), { shownDigests: typeof b.digests === "object" && b.digests !== null ? (b.digests as Record<string, unknown>) : {} }),
  );
}
