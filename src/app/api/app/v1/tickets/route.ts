import type { NextRequest } from "next/server";

import { TicketList } from "@/api-schema/v1";
import { asOf, cursorParam, limitParam, pagingJson, param, searchParam, serve, ticketJson, uuidParam, wordParam } from "@/api-schema/serve";
import { capped } from "@/db/paging";
import { NEEDS_YOU } from "@/db/needs";
import { getProjects, getSync, getTicketCounts, getTicketPage } from "@/live/data";

/**
 * GET /api/app/v1/tickets?project=&state=&group=&release=&source=&source_type=&bridge=&q=&limit=&cursor= — tickets,
 * newest change first, a page at a time (keyset), with counts per state over every matching ticket and the projects.
 * `source` is the source system; `q` searches number, source key, external ref and title words.
 */
export async function GET(req: NextRequest) {
  return serve(TicketList, async () => {
    const project = param(req, "project");
    const state = wordParam(param(req, "state"), "state");
    const needs = state === "needs"; // blocked and held together
    const group = param(req, "group");
    const release = param(req, "release");
    const source = param(req, "source");
    const sourceType = param(req, "source_type");
    const bridge = uuidParam(param(req, "bridge"), "bridge");
    const q = searchParam(req);
    const limit = limitParam(req);
    const f = { group, release, source, sourceType, bridge };
    const [sync, page, counts, projects] = await Promise.all([
      getSync(),
      getTicketPage({ state: needs ? undefined : state, states: needs ? NEEDS_YOU : undefined, project, filter: f, q, cursor: cursorParam(req), limit }),
      getTicketCounts(project, f, q),
      getProjects(),
    ]);
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const matching = needs ? NEEDS_YOU.reduce((n, st) => n + (counts[st] ?? 0), 0) : state ? (counts[state] ?? 0) : total;
    return {
      as_of: asOf(sync),
      project: project ?? null,
      state: state ?? null,
      group: group ?? null,
      release: release ?? null,
      source: source ?? null,
      source_type: sourceType ?? null,
      bridge: bridge ?? null,
      q: q ?? null,
      counts,
      total,
      projects: projects.map((p) => ({ project: p.project, tickets: p.n })),
      tickets: page.rows.map(ticketJson),
      limit,
      more: page.next !== null,
      ...pagingJson(page, capped(matching)),
      changed_since_start: page.changedSince,
    };
  });
}
