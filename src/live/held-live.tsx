/**
 * The held filter of Tickets (`/tickets?state=held`), read on the server from the copy (src/live/data-held.ts)
 * and handed as plain data to the views (src/screens/held.tsx).
 */
import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { sizeOf } from "@/db/needs-window";
import type { HeldData } from "@/screens/held";
import { SKIP } from "@/server/bulk";
import { requestOptions } from "@/server/requests";

import { getHeld, getHeldSets } from "./data-held";
import { getQueues, getQueueSupport } from "./data-queues";
import { HeldClient } from "./held-client";
import { isOpen } from "./queues-map";

/** Why the tickets of a Bridge cannot be approved here, per Bridge that cannot. */
type Not = Map<string, string>;

/** Who may approve here: on any Bridge that takes `ticket.approve` and shares its texts. The rows of the others cannot be selected. */
async function canApprove(bridgeIds: string[], not: Not): Promise<HeldData["can"]> {
  try {
    const [w, ws] = await Promise.all([whoAmI(), currentWorkspaceId()]);
    const o = (await Promise.all(bridgeIds.map((b) => requestOptions(db(), w, ws, b).catch(() => null)))).filter((x) => x !== null);
    for (const b of bridgeIds) {
      const x = o.find((y) => y.bridge_id === b);
      if (!x?.may.includes("ticket.approve")) not.set(b, x && x.takes.includes("ticket.approve") && !x.text_shared ? SKIP.notShared : SKIP.notTaken);
    }
    if (o.some((x) => x.may.includes("ticket.approve"))) return { kind: "yes" };
    if (!o.length) return { kind: "no", line: "No Bridge has connected yet." };
    if (!o[0].on) return { kind: "no", line: "This app sends no requests yet: its operator sets REQUEST_SIGNING_KEY." };
    if (o.every((x) => !x.text_shared)) return { kind: "no", line: "The Bridge does not share ticket texts, so nobody approves here what they could not read." };
    return { kind: "no", line: "To approve here: ticket_actions = true in [cloud] of the Bridge's torca.toml." };
  } catch {
    return { kind: "no", line: "" };
  }
}

type HeldIn = { project?: string; queues?: { bridgeId: string; id: string }[]; queue?: string; group?: string; release?: string; q?: string; page?: string; size?: string; scope?: HeldData["scope"] };

/**
 * The held list as the held filter of Tickets shows it, also for a queue's Held tab (`queues` and `scope`): one rule for the rows, the
 * digest each is shown with and who may approve (src/server/bulk.ts checks it all again).
 */
export async function heldData(o: HeldIn, now: Date): Promise<HeldData> {
  const [queues, support, sets] = await Promise.all([getQueues(), getQueueSupport(), o.scope ? Promise.resolve({ groups: [], releases: [] }) : getHeldSets(o.project)]);
  const live = queues.filter(isOpen);
  const chosen = o.queues ?? (o.queue ? live.filter((x) => x.name === o.queue).map((x) => ({ bridgeId: x.bridgeId, id: x.id })) : undefined);
  const page = await getHeld({ project: o.project, queues: chosen, group: o.group, release: o.release, q: o.q, page: o.page, size: sizeOf(o.size) });
  const qn = new Map(queues.map((x) => [`${x.bridgeId}/${x.id}`, x.name]));
  const bn = new Map(support.map((s) => [s.bridgeId, s.name]));
  const not: Not = new Map();
  const can = await canApprove(support.map((s) => s.bridgeId), not);
  return {
    rows: page.rows.map((t) => ({
      bridgeId: t.bridgeId, bridge: bn.size > 1 ? (bn.get(t.bridgeId) ?? null) : null, id: t.id, title: t.title, project: t.project,
      queue: t.queue ? (qn.get(`${t.bridgeId}/${t.queue}`) ?? t.queue) : null, group: t.group, release: t.release, updatedAt: t.updatedAt.toISOString(),
      // a reason of its own only where other rows can be approved; else the bar says it once for all
      digest: not.has(t.bridgeId) ? null : t.digest, why: can.kind === "yes" ? (not.get(t.bridgeId) ?? null) : null,
    })),
    total: page.total, page: page.page, pages: page.pages, size: page.size,
    filters: { project: o.project, queue: o.queue, group: o.group, release: o.release, q: o.q },
    values: { queues: [...new Set(live.map((x) => x.name))].sort(), groups: sets.groups, releases: sets.releases },
    can,
    now: now.toISOString(),
    scope: o.scope,
  };
}

/** The list in the browser: the selection is per workspace and person, the same on Tickets and a queue's Held tab. */
export async function HeldList({ d }: { d: HeldData }) {
  return <HeldClient d={d} store={`torca_held_sel:${await currentWorkspaceId()}`} user={(await whoAmI()).userId ?? "none"} />;
}
