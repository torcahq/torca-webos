/** Reads for the Held and Projects pages and the project panel, in the workspace of the request (src/db/held.ts). */
import type { ProjectDetailT, ProjectT } from "@/api-schema/v1";
import { findProject, heldList, heldSets, projectHistory, projectLine, projectRows, type HeldQuery, type ProjectRow } from "@/db/held";
import { withWorkspace } from "@/db/workspace";

export const getHeld = (o: HeldQuery) => withWorkspace((ws) => heldList(ws, o));
export const getHeldSets = (project?: string) => withWorkspace((ws) => heldSets(ws, project));
export const getProjectRows = () => withWorkspace((ws) => projectRows(ws));

export function projectJson(p: ProjectRow): ProjectT {
  return {
    bridge_id: p.bridgeId, name: p.name, queue: p.queue ? { id: p.queue, name: p.queueName } : null, weight: p.weight, max_running: p.maxRunning,
    running: p.running, ready: p.ready, held: p.held, set_by: p.setBy, set_at: p.setAt, digest: p.digest, has_state: p.hasState,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `name` or `name@<Bridge id>`; null when it finds none, or two Bridges have it and none is named. */
export async function getProjectDetail(id: string, asOf: string | null): Promise<ProjectDetailT | null> {
  const at = id.lastIndexOf("@");
  const bridge = at > 0 && UUID.test(id.slice(at + 1)) ? id.slice(at + 1) : undefined;
  const name = bridge ? id.slice(0, at) : id;
  return withWorkspace(async (ws) => {
    const found = await findProject(ws, name, bridge);
    if (found.length !== 1) return null;
    const p = found[0];
    const [line, history] = await Promise.all([projectLine(ws, p), projectHistory(ws, p, 1)]);
    return {
      as_of: asOf,
      project: projectJson(p),
      address: p.address,
      base_branch: p.baseBranch,
      publisher: p.publisher,
      line: line.map((l) => ({ id: l.id, title: l.title, position: l.position, starts_at: l.startsAt?.toISOString() ?? null })),
      history: {
        total: history.total,
        rows: history.rows.map((r) => ({ at: r.ts.toISOString(), kind: r.kind, by: r.createdBy ?? (typeof r.data.requested_by === "string" ? r.data.requested_by : null), changed: Array.isArray(r.data.changed) ? r.data.changed.filter((x): x is string => typeof x === "string") : [] })),
      },
    };
  });
}
