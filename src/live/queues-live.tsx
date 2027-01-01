/**
 * The live queue screens: "what is next" (a section of Live), /queues and /queues/<name>. They read the copy
 * (src/live/data-queues.ts) and hand plain data to the views in src/screens/queues.tsx.
 */
import { Suspense, type ReactNode } from "react";
import { notFound, redirect } from "next/navigation";

import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import type { PendingQueue, QueueRow } from "@/db/queues";
import { LanesCard } from "@/screens/lanes";
import { NewQueue, NewQueueScreen, NextScreen, QueueScreen, QueueSettingsScreen, QueuesScreen, tabOf, type CanChange, type LineItem, type Machine, type NextData, type QueueItem } from "@/screens/queues";
import { requestOptions } from "@/server/requests";

import { getHosts, getRoutes, getSync } from "./data";
import { activityLine } from "./activity-rules";
import { getLaneCounts, getLaneTickets, getLaneWaiting, getLikelyNext, getLineView, getPendingQueues, getDoneAmong, getNeedsYou, getQueue, getQueueGroups, getQueueHistory, getQueueStats, getQueueTickets, getQueues, getQueueSupport, getRenamedTo, getRunningByHost, getUsualTimes } from "./data-queues";
import { heldData, HeldList } from "./held-live";
import { LANE_PLACES, lanesOf } from "./lanes-map";
import { ActionBar } from "./action-bar";
import { machineRowOf } from "./host-rows";
import { QueueFormLive, type OtherQueue } from "./queue-actions";
import type { QueueBase } from "./queue-rules";
import { ageS, hostWord, runName, stageOf, word } from "./format";
import { isOpen, planState, queuesState, type PlanState } from "./queues-map";
import { LiveShell, withProject } from "./screens";
import { tagHref, tagsOf } from "./queue-tags";
import { budgetOf, pauseOf, routeLineOf, unclaimedRoutes } from "./queue-limits";
import { NeedsBanner, ProgressCard, QueueTickets, type PageTicket } from "@/screens/queue-progress";
import { countsOf, filterOf, KNOWN_STATES, nextLine, STATES_OF } from "./queue-progress";
import { LimitsCards } from "@/screens/limits";

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** `bridge`: the Bridge's name, only when the workspace has several. */
export function queueItem(q: QueueRow, bridge: string | null = null): QueueItem {
  return {
    bridge, bridgeId: q.bridgeId, id: q.id, name: q.name, priority: q.priority, weight: q.weight, sharePct: q.sharePct, maxRunning: q.maxRunning, isDefault: q.isDefault, paused: q.paused, projects: q.projects,
    running: q.running, ready: q.ready, held: q.held, tags: q.tags, inReview: q.inReview, blocked: q.blocked, stuck: q.stuck, needsAttention: q.needsAttention,
    changedAt: iso(q.changedAt), changedBy: q.changedBy, deletedAt: iso(q.deletedAt), closedAt: iso(q.closedAt), oldNames: q.oldNames, route: q.route,
  };
}

/** Whether the Bridge is offline as the shell decides it: a failed push, or no copy for longer than the push allows. */
async function bridgeOffline(now: Date) {
  const sync = await getSync();
  const age = sync && sync.syncedAt.getTime() > 0 ? ageS(sync.syncedAt, now) : null;
  return Boolean(sync && age !== null && (sync.lastError || age > sync.push.staleS));
}

/** The queue's name for a ticket's queue id (same Bridge). */
const nameOf = (queues: QueueRow[]) => {
  const m = new Map(queues.map((q) => [`${q.bridgeId}/${q.id}`, q.name]));
  return (bridgeId: string, id: string | null) => (id ? (m.get(`${bridgeId}/${id}`) ?? id) : null);
};

/** A Bridge's name, or null while the workspace has only one. */
const bridgeNames = (support: { bridgeId: string; name: string }[]) => {
  const m = new Map(support.map((s) => [s.bridgeId, s.name]));
  return (bridgeId: string) => (m.size > 1 ? (m.get(bridgeId) ?? null) : null);
};

/** A queue asked for here that the Bridge has not made yet: a row that cannot be opened or changed. */
function waitingItem(p: PendingQueue, bridge: string | null): QueueItem {
  return {
    bridge, bridgeId: p.bridgeId, id: `request-${p.requestId}`, name: p.name ?? "", priority: p.priority, weight: p.weight, sharePct: 0, maxRunning: p.maxRunning, isDefault: false, paused: false, projects: p.projects,
    running: 0, ready: 0, held: 0, tags: [], inReview: null, blocked: null, stuck: null, needsAttention: false, changedAt: null, changedBy: null, deletedAt: null, oldNames: {}, route: null, waiting: true,
  };
}

/**
 * Who may make and change queues, decided on the server with the same rules as every request (src/server/requests.ts):
 * an admin on a Bridge that takes `queue.add`, a member, or switched off with the line that says how to switch it on.
 */
async function canChange(bridgeIds: string[]): Promise<CanChange> {
  try {
    const [w, ws] = await Promise.all([whoAmI(), currentWorkspaceId()]);
    const all = await Promise.all(bridgeIds.map((b) => requestOptions(db(), w, ws, b).catch(() => null)));
    const o = all.filter((x) => x !== null);
    if (!o.length) return { kind: "off", line: "No Bridge has connected yet." };
    if (o.some((x) => x.may.includes("queue.add"))) return { kind: "admin" };
    if (!o[0].on) return { kind: "off", line: "This app sends no requests yet: its operator sets REQUEST_SIGNING_KEY." };
    if (!o.some((x) => x.takes.includes("queue.add"))) return { kind: "off", line: "To make queues here: queue_actions = true in [cloud] of the Bridge's torca.toml." };
    return { kind: "member" };
  } catch {
    return { kind: "off", line: "" };
  }
}

const lite = (q: QueueRow) => ({ id: q.id, name: q.name, bridgeId: q.bridgeId, paused: q.paused, deletedAt: iso(q.deletedAt), closedAt: iso(q.closedAt), changedAt: iso(q.changedAt) });

/** Per Bridge: its live queues (for the share, the names taken and the default) and its projects. */
async function formData() {
  const [queues, support] = await Promise.all([getQueues(), getQueueSupport()]);
  const byBridge: Record<string, OtherQueue[]> = {};
  for (const q of queues.filter(isOpen)) (byBridge[q.bridgeId] ??= []).push({ id: q.id, name: q.name, priority: q.priority, weight: q.weight, isDefault: q.isDefault, changedAt: iso(q.changedAt), oldNames: Object.keys(q.oldNames) });
  // a closed queue keeps its name, a deleted one while it can be restored
  for (const q of queues.filter((x) => !isOpen(x))) (byBridge[q.bridgeId] ??= []).push({ id: q.id, name: q.name, priority: q.deletedAt ? "deleted" : "closed", weight: 0, isDefault: false, changedAt: iso(q.changedAt), oldNames: Object.keys(q.oldNames) });
  return { queues, byBridge, bridges: support.map((s) => ({ id: s.bridgeId, name: s.name })) };
}

export type NextQuery = { queue?: string; page?: string; waitPage?: string };

/** What the machine row shows besides name and state: the same values as the Hosts list. */
const extras = (h: Parameters<typeof machineRowOf>[0], peek: string) => {
  const m = machineRowOf(h, peek);
  return { why: m.why ?? undefined, cpu: m.cpu ?? undefined, memory: m.memory ?? undefined, torca: m.torca ?? undefined, agents: m.agents ?? undefined, lastReport: m.lastReport ?? undefined };
};

/** Every worker with what is in its slots and what it likely starts next: the machine cards of /pipeline and /queues. */
export async function getMachines(): Promise<Machine[]> {
  const [hosts, running, likely, usual] = await Promise.all([getHosts(), getRunningByHost(), getLikelyNext(), getUsualTimes()]);
  const dup = new Set(hosts.filter((h, i) => hosts.findIndex((x) => x.name === h.name) !== i).map((h) => h.name));
  return hosts.map((h) => ({
    name: h.name,
    peek: dup.has(h.name) ? `${h.name}@${h.bridgeId}` : h.name,
    status: hostWord(h),
    ...extras(h, dup.has(h.name) ? `${h.name}@${h.bridgeId}` : h.name),
    bridgeId: h.bridgeId,
    paused: hostWord(h) === "paused",
    draining: h.draining,
    used: h.slotsUsed,
    inEffect: h.slotsLimit,
    max: h.load.slots_max,
    takesWork: !h.stale && h.accepting && !h.draining,
    running: running
      .filter((r) => r.bridgeId === h.bridgeId && r.host === h.name)
      .map((r) => {
        const n = runName(r);
        return { id: r.ticketId, jobKey: r.jobKey, name: n.key, title: n.title, project: n.project, stage: stageOf(r.phase)?.stage ?? word(r.state), startedAt: iso(r.started), usualS: r.ticketId === null ? null : (usual.get(`${r.bridgeId}/${r.project}`) ?? null) };
      }),
    next: likely.filter((r) => r.bridgeId === h.bridgeId && r.host === h.name).map((r) => ({ id: r.ticketId, title: r.title, startsAt: iso(r.startsAt) })),
  }));
}

/**
 * "Next to start, by queue": the same stored plan as the line, mapped to lanes (src/live/lanes-map.ts). Not filtered by
 * project or queue: a lane's places are places in the whole pool.
 */
async function Lanes({ now, state, can }: { now: Date; state: PlanState; can: CanChange }) {
  const [queues, tickets, counts, waiting, support] = await Promise.all([getQueues(), getLaneTickets(LANE_PLACES), getLaneCounts(), getLaneWaiting(), getQueueSupport()]);
  const groups = lanesOf({
    queues: queues.map((q) => ({ ...q, deletedAt: iso(q.deletedAt), closedAt: iso(q.closedAt), changedAt: iso(q.changedAt) })),
    tickets: tickets.map((t) => ({ ...t, startsAt: iso(t.startsAt) })),
    counts,
    waiting,
    planKnown: state !== "too-old" && state !== "none",
    bridges: support.map((s) => ({ id: s.bridgeId, name: s.name })),
  });
  return <LanesCard d={{ groups, state }} now={now} can={can} moreHref={(l) => `/?queue=${encodeURIComponent(l.name)}`} />;
}

/** The plan on Live: the plan as the views want it. */
export async function NextSection({ now, project, q, top, runs, needs }: { now: Date; project?: string; q: NextQuery; top?: ReactNode; runs?: ReactNode; needs?: ReactNode }) {
  const queues = await getQueues();
  const live = queues.filter(isOpen);
  // a name can stand for one queue on each Bridge
  const chosen = q.queue ? live.filter((x) => x.name === q.queue).map((x) => ({ bridgeId: x.bridgeId, id: x.id })) : undefined;
  const [view, support, offline, machines] = await Promise.all([
    getLineView({ project, queues: chosen, page: q.page, waitPage: q.waitPage }),
    getQueueSupport(),
    bridgeOffline(now),
    getMachines(),
  ]);
  const qn = nameOf(queues);
  const bridgeName = bridgeNames(support);
  const item = (r: (typeof view.next.rows)[number]): LineItem => ({ bridge: bridgeName(r.bridgeId), state: r.state, id: r.ticketId, title: r.title, project: r.project, queue: qn(r.bridgeId, r.queue), position: r.position, host: r.likelyHost, startsAt: iso(r.startsAt), reason: r.reason, waitsForMachine: r.waitsForMachine });
  const oldest = view.heads.reduce<Date | null>((a, h) => (!a || h.at < a ? h.at : a), null);
  const d: NextData = {
    state: planState({ offline, heads: view.heads, versions: support.map((s) => s.version), anyPlan: support.some((s) => s.plan) }),
    asOf: iso(oldest),
    cut: view.heads.some((h) => h.cut),
    versions: [...new Set(support.map((s) => s.version).filter((v): v is string => Boolean(v)))],
    counts: view.counts,
    machines,
    next: { ...view.next, rows: view.next.rows.map(item) },
    waiting: { ...view.waiting, rows: view.waiting.rows.map(item) },
    held: { total: view.held.total, rows: view.held.rows.map((t) => ({ bridge: bridgeName(t.bridgeId), id: t.id, title: t.title, project: t.project, queue: qn(t.bridgeId, t.queue), updatedAt: t.updatedAt.toISOString() })) },
    fromTickets: view.fromTickets,
    withoutPlan: view.fromTickets ? [] : support.filter((s) => !s.plan).map((s) => s.name),
    heldHref: withProject("/tickets?state=held", project),
  };
  const can = await canChange(support.map((s) => s.bridgeId));
  return <NextScreen d={d} now={now} lanes={<Lanes now={now} state={d.state} can={can} />} top={top} runs={runs} needs={needs} />;
}

/** "New queue" in the page header, where every page has its main button. With changes off the page itself says how to switch them on. */
async function NewQueueAction() {
  const can = await canChange((await getQueueSupport()).map((s) => s.bridgeId));
  return can.kind === "off" ? null : <NewQueue can={can} />;
}

export async function LiveQueues({ queue, project, tag }: { queue?: string; project?: string; tag?: string | string[] } = {}) {
  const chosen = tagsOf(tag);
  return (
    <LiveShell page="Queues" project={project} queue={queue} title="Queues" sub="One queue per piece of work · progress counted from its tickets, the rest as the Bridge last sent it" actions={<Suspense fallback={null}><NewQueueAction /></Suspense>}>
      {async (now) => {
        const [queues, support, offline, pending, heads, sync, routeRows] = await Promise.all([getQueues(), getQueueSupport(), bridgeOffline(now), getPendingQueues(), getLineView({ queues: [] }), getSync(), getRoutes()]);
        const stats = await getQueueStats(queues.filter(isOpen).map((q) => ({ bridgeId: q.bridgeId, id: q.id })));
        const versions = support.map((s) => s.version);
        const state = queuesState({ offline, versions, anyQueues: support.some((s) => s.queues) });
        const bridgeName = bridgeNames(support);
        const can = await canChange(support.map((s) => s.bridgeId));
        const names = Object.fromEntries(queues.map((q) => [q.id, q.name]));
        const rows = new Map(queues.map((q) => [`${q.bridgeId}/${q.id}`, q]));
        const budgets = sync?.budgets ?? [];
        const pauses = sync?.pauses ?? [];
        const routes = routeRows.map((r) => ({ route: r.route, unstarted: r.unstarted, seenAt: iso(r.seenAt) }));
        const items = queues.map((q) => {
          const item = queueItem(q, bridgeName(q.bridgeId));
          const p = pauseOf(q, pauses);
          const st = stats.get(`${q.bridgeId}/${q.id}`);
          return { ...item, progress: st ? { byState: st.byState, about: st.about, lastChange: iso(st.lastChange) } : undefined, budget: budgetOf(q, budgets), pause: p ? { reason: p.reason ?? null } : null, routeLine: isOpen(q) ? routeLineOf(q, routes) : null };
        });
        const waiting = pending.map((p) => waitingItem(p, bridgeName(p.bridgeId)));
        const byQueue = <T extends { name: string }>(xs: T[]) => (queue ? xs.filter((x) => x.name === queue) : xs);
        return (
          <QueuesScreen
            queues={byQueue(items)}
            waiting={byQueue(waiting)}
            now={now}
            lanes={<Lanes now={now} state={planState({ offline, heads: heads.heads, versions, anyPlan: support.some((s) => s.plan) })} can={can} />}
            state={state}
            can={can}
            actions={(item) => {
              const row = rows.get(`${item.bridgeId}/${item.id}`);
              return row ? <ActionBar kind="queue" row q={lite(row)} names={names} /> : null;
            }}
            versions={[...new Set(versions.filter((v): v is string => Boolean(v)))]}
            limits={<LimitsCards now={now} budgets={budgets} budgetsAt={iso(sync?.budgetsAt ?? null)} pauses={pauses} routes={unclaimedRoutes(queues.filter(isOpen), routes)} />}
            tags={{ chosen, href: (c) => tagHref({ queue, project }, c) }}
          />
        );
      }}
    </LiveShell>
  );
}

export async function LiveNewQueue() {
  return (
    <LiveShell page="Queues" picker={false} title="New queue" sub="as torca queue add · the Bridge makes it">
      {async () => {
        const f = await formData();
        return <NewQueueScreen form={<QueueFormLive mode="new" bridges={f.bridges} queues={f.byBridge} cancelHref="/queues" />} />;
      }}
    </LiveShell>
  );
}

export type QueuePageQuery = { tab?: string; state?: string; page?: string; size?: string; held?: string; heldSize?: string; history?: string; historySize?: string };

const histSize = (v: string | undefined) => (v === "25" ? 25 : v === "50" ? 50 : 10);
/** The page size of the ticket list: 10, 25 or 50; 25 when the address says none. */
const ticketSize = (v: string | undefined) => (v === "10" ? 10 : v === "50" ? 50 : 25);

export async function LiveQueue({ name, q: query }: { name: string; q: QueuePageQuery }) {
  let found = await getQueue(name);
  if (!found) {
    // just renamed here: the copy has the old name until the Bridge sends the queue again
    const r = await getRenamedTo(name);
    const f = r ? await getQueue(`${r.id}@${r.bridgeId}`) : null;
    if (f) found = { ...f, page: name, moved: false };
  }
  if (!found) notFound();
  const tab = tabOf(query.tab);
  // an id, an earlier name or a name two Bridges share leads to the queue's own address
  if (found.moved) redirect(`/queues/${encodeURIComponent(found.page)}${tab !== "tickets" ? `?tab=${tab}` : ""}`);
  const q = found.queue;
  const page = found.page;
  if (tab === "settings" && isOpen(q))
    return (
      <LiveShell page="Queues" picker={false} title={`Queue ${q.name}`} sub="settings">
        {async () => {
          const f = await formData();
          const base: QueueBase & { bridgeId: string; changedAt: string | null } = { id: q.id, name: q.name, priority: q.priority, weight: q.weight, maxRunning: q.maxRunning, isDefault: q.isDefault, bridgeId: q.bridgeId, changedAt: iso(q.changedAt), tags: q.tags };
          return (
            <QueueSettingsScreen
              page={page}
              held={q.held}
              form={<QueueFormLive key={`${q.bridgeId}/${q.id}`} mode="edit" bridges={f.bridges} base={base} queues={f.byBridge} cancelHref={`/queues/${encodeURIComponent(page)}`} />}
            />
          );
        }}
      </LiveShell>
    );
  const shown = tab === "settings" ? "tickets" : tab;
  const ref = { bridgeId: q.bridgeId, id: q.id };
  const filter = filterOf(query.state);
  return (
    <LiveShell page="Queues" picker={false} title={`Queue ${q.name}`} sub="one piece of work">
      {async (now) => {
        const [stats, hist, queues, held] = await Promise.all([
          getQueueStats([ref]),
          shown === "activity" ? getQueueHistory(q, query.history, histSize(query.historySize)) : Promise.resolve({ page: 1, pages: 1, size: 10, total: 0, rows: [] as Awaited<ReturnType<typeof getQueueHistory>>["rows"] }),
          getQueues(),
          heldData({ queues: [{ bridgeId: q.bridgeId, id: q.id }], page: shown === "held" ? query.held : undefined, size: query.heldSize, scope: { pageParam: "held_page", sizeParam: "held_size", empty: "No ticket of this queue is held." } }, now),
        ]);
        const names = Object.fromEntries(queues.filter((x) => x.bridgeId === q.bridgeId).map((x) => [x.id, x.name]));
        const st = stats.get(`${q.bridgeId}/${q.id}`);
        const counts = countsOf(st?.byState ?? {});
        const base = `/queues/${encodeURIComponent(page)}`;
        let main: ReactNode = null;
        if (shown === "tickets") {
          const [rows, groups, needs] = await Promise.all([
            getQueueTickets(ref, { states: filter ? STATES_OF[filter] : null, known: KNOWN_STATES, page: query.page, size: ticketSize(query.size) }),
            getQueueGroups(ref),
            getNeedsYou(ref),
          ]);
          const done = await getDoneAmong(q.bridgeId, rows.rows.flatMap((t) => t.afterIds));
          const list: PageTicket[] = rows.rows.map((t) => ({
            id: t.id, title: t.title, repository: t.project, state: word(t.state), group: t.group, changed: iso(t.updatedAt),
            reason: nextLine({ state: t.state, afterIds: t.afterIds, prUrl: t.prUrl, machine: t.machine, reason: t.reason, position: t.position }, done),
          }));
          main = (
            <>
              <ProgressCard counts={counts} />
              <NeedsBanner counts={counts} first={needs} filterHref={`${base}?state=needs`} heldHref={`${base}?tab=held`} />
              <QueueTickets page={{ ...rows, rows: list }} heads={groups} now={now} counts={counts} filter={filter} />
            </>
          );
        }
        return (
          <QueueScreen
            now={now}
            page={page}
            tab={shown}
            main={main}
            about={st?.about ?? null}
            lastChange={iso(st?.lastChange ?? q.changedAt)}
            settingsHref={`${base}?tab=settings`}
            heldCount={held.total}
            held={<HeldList d={held} />}
            actions={<ActionBar kind="queue" q={lite(q)} names={Object.fromEntries(queues.map((x) => [x.id, x.name]))} />}
            d={{
              q: queueItem(q),
              history: {
                ...hist,
                rows: hist.rows.map((e) => ({ key: `${e.source}:${e.id}`, at: e.ts.toISOString(), ...activityLine({ kind: e.kind, data: e.data, createdBy: e.createdBy, args: e.args, result: e.result }, names) })),
              },
            }}
          />
        );
      }}
    </LiveShell>
  );
}
