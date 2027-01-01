import type { NextRequest } from "next/server";

import { RunList } from "@/api-schema/v1";
import { asOf, cursorParam, intParam, limitParam, pagingJson, param, runJson, serve, uuidParam } from "@/api-schema/serve";
import { getRunPage, getSync } from "@/live/data";
import { getRunCount } from "@/live/data-api";

/**
 * GET /api/app/v1/runs?project=&ticket=&host=&bridge=&limit=&cursor= — runs, newest first, a page at a time. With `ticket`, that
 * ticket's runs (any project); with `host`, the runs on that host (of one Bridge with `bridge`).
 */
export async function GET(req: NextRequest) {
  return serve(RunList, async () => {
    const ticket = intParam(param(req, "ticket"), "ticket");
    const project = ticket !== undefined ? undefined : param(req, "project");
    const host = param(req, "host");
    const bridge = uuidParam(param(req, "bridge"), "bridge");
    const limit = limitParam(req);
    const o = { project, ticket, host, bridge };
    const [sync, page, n] = await Promise.all([getSync(), getRunPage({ ...o, cursor: cursorParam(req), limit }), getRunCount(o)]);
    return {
      as_of: asOf(sync),
      project: project ?? null,
      ticket: ticket ?? null,
      host: host ?? null,
      runs: page.rows.map(runJson),
      limit,
      more: page.next !== null,
      ...pagingJson(page, n),
    };
  });
}
