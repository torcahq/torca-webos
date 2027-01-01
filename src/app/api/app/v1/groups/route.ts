import type { NextRequest } from "next/server";

import { GroupList } from "@/api-schema/v1";
import { ApiError, asOf, cursorParam, limitParam, pagingJson, param, searchParam, serve, setJson, uuidParam } from "@/api-schema/serve";
import { getSets, getSync, type SetKind } from "@/live/data";

/**
 * GET /api/app/v1/groups?kind=group|release&key=&project=&bridge=&q=&limit=&cursor= — groups and releases with "n of m
 * done", cost and open PRs, counted in the database over every ticket of the set, a page at a time (the aggregate is
 * paged in SQL). Without `kind`, both kinds in one list. With `project`, only that project's tickets are counted.
 */
export async function GET(req: NextRequest) {
  return serve(GroupList, async () => {
    const kindIn = param(req, "kind");
    if (kindIn !== undefined && kindIn !== "group" && kindIn !== "release") throw new ApiError(400, "bad_request", 'kind must be "group" or "release"');
    const kind = kindIn as SetKind | undefined;
    const project = param(req, "project");
    const key = param(req, "key");
    const bridge = uuidParam(param(req, "bridge"), "bridge");
    const q = searchParam(req);
    const limit = limitParam(req);
    const [sync, page] = await Promise.all([getSync(), getSets({ kind: kind ? [kind] : ["group", "release"], project, key, bridge, q, limit, cursor: cursorParam(req) })]);
    return {
      as_of: asOf(sync),
      project: project ?? null,
      kind: kind ?? null,
      key: key ?? null,
      bridge: bridge ?? null,
      q: q ?? null,
      groups: page.rows.map(setJson),
      limit,
      more: page.more,
      ...pagingJson(page, page.total),
    };
  });
}
