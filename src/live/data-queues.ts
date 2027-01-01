/** Reads for the queue screens and their API, in the workspace of the request (src/db/queues.ts). */
import type { TicketQueueT } from "@/api-schema/v1";
import { findQueue, pendingQueues, renamedTo, likelyNextByHost, lineView, queueHistory, queuePages, queueRows, queueSupport, runningByHost, ticketPlace, usualTimes, type LineQuery, type QueueRow } from "@/db/queues";
import { laneCounts, laneTickets, laneWaiting } from "@/db/lanes";
import { doneAmong, needsYou, openTickets, queueGroups, queueStats, queueTickets } from "@/db/queue-view";
import { withWorkspace } from "@/db/workspace";

export const getQueueStats = (qs: { bridgeId: string; id: string }[]) => withWorkspace((ws) => queueStats(ws, qs));
export const getQueueGroups = (q: { bridgeId: string; id: string }) => withWorkspace((ws) => queueGroups(ws, q));
export const getQueueTickets = (q: { bridgeId: string; id: string }, o: Parameters<typeof queueTickets>[2]) => withWorkspace((ws) => queueTickets(ws, q, o));
export const getDoneAmong = (bridgeId: string, ids: number[]) => withWorkspace((ws) => doneAmong(ws, bridgeId, ids));
export const getNeedsYou = (q: { bridgeId: string; id: string }) => withWorkspace((ws) => needsYou(ws, q));
export const getOpenTickets = (q: { bridgeId: string; id: string }) => withWorkspace((ws) => openTickets(ws, q));
export const getLineView = (o: LineQuery) => withWorkspace((ws) => lineView(ws, o));
export const getQueueSupport = () => withWorkspace((ws) => queueSupport(ws));
export const getQueues = () => withWorkspace((ws) => queueRows(ws));
export const getQueue = (nameOrId: string, now?: Date) => withWorkspace((ws) => findQueue(ws, nameOrId, now));
export const getQueueHistory = (q: { bridgeId: string; id: string }, page: unknown, size?: 10 | 25 | 50) => withWorkspace((ws) => queueHistory(ws, q, page, size));
export const getLaneTickets = (places?: number) => withWorkspace((ws) => laneTickets(ws, places));
export const getLaneCounts = () => withWorkspace((ws) => laneCounts(ws));
export const getLaneWaiting = () => withWorkspace((ws) => laneWaiting(ws));
export const getLikelyNext = () => withWorkspace((ws) => likelyNextByHost(ws));
export const getRunningByHost = () => withWorkspace((ws) => runningByHost(ws));
export const getUsualTimes = () => withWorkspace((ws) => usualTimes(ws));
export const getTicketPlace = (t: { bridgeId: string; id: number; queue: string | null; state: string }) => withWorkspace((ws) => ticketPlace(ws, t));

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** `page`: the queue's address under /queues (see `queuePages`). */
export function queueJson(q: QueueRow, page: string): TicketQueueT {
  return {
    id: q.id, page, bridge_id: q.bridgeId, name: q.name, priority: q.priority, weight: q.weight, share_pct: q.sharePct, max_running: q.maxRunning, route: q.route, default: q.isDefault,
    paused: q.paused, projects: q.projects, running: q.running, ready: q.ready, held: q.held, changed_at: iso(q.changedAt), changed_by: q.changedBy, deleted_at: iso(q.deletedAt), closed_at: iso(q.closedAt), old_names: q.oldNames,
    tags: q.tags, in_review: q.inReview, blocked: q.blocked, stuck: q.stuck, needs_attention: q.needsAttention,
  };
}

export function queuesJson(rows: QueueRow[]): TicketQueueT[] {
  const pages = queuePages(rows);
  return rows.map((q) => queueJson(q, pages.get(`${q.bridgeId}/${q.id}`)!));
}

export const getPendingQueues = () => withWorkspace((ws) => pendingQueues(ws));
export const getRenamedTo = (name: string) => withWorkspace((ws) => renamedTo(ws, name));
