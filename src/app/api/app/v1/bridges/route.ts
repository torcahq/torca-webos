import { BridgeList } from "@/api-schema/v1";
import { serve } from "@/api-schema/serve";
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { isAdmin, listBridges } from "@/server/bridges";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** GET /api/app/v1/bridges — the Bridges of the current workspace, by name. Token prefixes only, never a token. */
export async function GET() {
  return serve(BridgeList, async () => {
    const now = new Date();
    const [orgId, who] = await Promise.all([currentWorkspaceId(), whoAmI()]);
    const rows = await listBridges(db(), orgId, now);
    return {
      as_of: now.toISOString(),
      can_manage: isAdmin(who),
      bridges: rows.map((b) => ({
        id: b.id,
        name: b.name,
        status: b.status,
        last_seen_at: iso(b.lastSeenAt),
        token_prefix: b.tokenPrefix,
        token_created_at: iso(b.tokenCreatedAt),
        token_unused: b.tokenUnused,
        last_used_at: iso(b.lastUsedAt),
        live_tokens: b.liveTokens,
        created_at: b.createdAt.toISOString(),
      })),
    };
  });
}
