import { serveAct } from "@/api-schema/serve";
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { undoMany } from "@/server/bulk";

/** POST /api/app/v1/requests/bulk/undo `{ ids }` — one Undo for every request of a bulk approval (src/server/bulk.ts). */
export async function POST(req: Request) {
  return serveAct(req, async (b) => undoMany(db(), await whoAmI(), await currentWorkspaceId(), b.ids, new Date()));
}
