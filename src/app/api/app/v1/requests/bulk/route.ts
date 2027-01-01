import { serveAct } from "@/api-schema/serve";
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { approveMany, BULK_BYTES } from "@/server/bulk";

/**
 * POST /api/app/v1/requests/bulk `{ tickets: [{ bridge, id, digest }] }` — approve these held tickets, each with the
 * digest the page showed for it (src/server/bulk.ts): at most 1000, sent as requests of at most 50.
 */
export async function POST(req: Request) {
  return serveAct(req, async (b) => approveMany(db(), await whoAmI(), await currentWorkspaceId(), b.tickets, new Date()), { maxBytes: BULK_BYTES });
}
