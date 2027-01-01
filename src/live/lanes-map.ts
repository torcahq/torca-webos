/**
 * "Next to start, by queue": the plain rule that turns the stored plan and the queues into lanes, one per queue, one
 * column per place in the whole pool. No React and no database: Node runs this file directly in tests.
 * Rules: docs/ui-rules.md "Next to start, by queue".
 */
import { attentionLine, statusWord } from "./queue-limits.ts";
import { isOpen, isShown } from "./queues-map.ts";

/** How many places the card shows; the rest of each lane is "+ n more". */
export const LANE_PLACES = 12;

export type LaneQueue = {
  bridgeId: string; id: string; name: string; priority: string; weight: number; maxRunning: number | null; isDefault: boolean;
  paused: boolean; running: number; ready: number; held: number; route: string | null; deletedAt: string | null; closedAt?: string | null;
  /** when the queue last changed; orders the queues that wait for approval */
  changedAt?: string | null;
  /** torca 1.10; missing or null: the Bridge sent none */
  inReview?: number | null; blocked?: number | null; stuck?: number | null; needsAttention?: boolean;
};
/** A planned ticket that is still ready in the copy, with its rank among those of its Bridge (1 = first). */
export type LaneTicket = { bridgeId: string; id: number; title: string; queue: string | null; position: number; rank: number; startsAt: string | null };
/** Per queue of a Bridge: how many of its ready tickets the plan places (`code` null), and the others by the plan's code. */
export type LaneCount = { bridgeId: string; queue: string | null; code: string | null; inLine: boolean; n: number; reason: string | null };

/** A handed-out ticket whose run has no machine yet, oldest first as sent. */
export type LaneWaiting = { bridgeId: string; id: number; title: string; queue: string | null };

export { WAITING_FOR_MACHINE } from "./row-map.ts";

/** One plain word group for each code the Bridge sends (torca docs/queues.md); a missing or unknown code is "for another reason". */
const CODE_WORDS: Record<string, string> = {
  after: "for another ticket",
  overlap: "for the same files",
  full: "for a free slot",
  no_machine: "for a machine that is online",
  machines: "for the queue's machines",
  paused: "for a pause to end",
  budget: "for a budget",
  quota: "for the account's quota",
  cap: "for a running limit",
  max_claims: "for the next pass",
  no_project: "for a repository that matches",
  other: "for another reason",
};
const OTHER_REASON = "for another reason";

/**
 * "17 ready, all waiting: 15 for another ticket, 2 for the same files": the counts per code, most frequent first (ties:
 * by the word), at most two, then "and n more". `full` is every group, for the hover.
 */
export function waitingWhy(counts: { code: string | null; n: number }[]): { short: string; full: string } | null {
  const by = new Map<string, number>();
  for (const c of counts) {
    const w = (c.code !== null && Object.hasOwn(CODE_WORDS, c.code) ? CODE_WORDS[c.code] : null) ?? OTHER_REASON;
    by.set(w, (by.get(w) ?? 0) + c.n);
  }
  const groups = [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  const total = groups.reduce((n, g) => n + g[1], 0);
  if (total === 0) return null;
  const list = (gs: [string, number][]) => gs.map(([w, n]) => `${n} ${w}`);
  const head = `${total} ready, all waiting: `;
  const rest = groups.slice(2).reduce((n, g) => n + g[1], 0);
  const shown = list(groups.slice(0, 2));
  return { short: head + (rest ? `${shown.join(", ")} and ${rest} more` : shown.join(", ")), full: head + list(groups).join(", ") };
}

export type Chip = { col: number; place: number; id: number; title: string; startsAt: string | null };
export type Lane = {
  key: string; bridgeId: string;
  /** null: a lane of tickets whose queue the copy does not have (deleted since the plan, or not sent) */
  id: string | null; name: string; priority: string | null;
  status: string; running: number | null; limit: number | null; ready: number; held: number | null;
  chips: Chip[];
  /** placed tickets beyond the shown places */
  more: number;
  /** why it cannot start: paused, at limit, or the counts per code ("17 ready, all waiting: …") */
  why: string | null;
  /** the whole list of reasons, for the hover */
  whyFull: string | null;
  /** ready tickets, the plan places none of them: the lane says "nothing can start yet" */
  nothingCanStart: boolean;
  /** tickets handed out whose run has no machine yet, before the planned places; the lane's running count includes them */
  machineWait: { id: number; title: string }[];
  nothingReady: boolean;
  /** "3 blocked · 2 stuck behind them" while the queue needs attention; the lane links it to the queue's blocked tickets */
  attention: string | null;
};
/** Queues with only held tickets (nothing running, ready or placed, not paused): one line, their lanes behind a disclosure. */
export type WaitingQueues = { queues: number; held: number; lanes: Lane[] };
export type LaneGroup = { bridgeId: string; bridge: string | null; columns: number[]; lanes: Lane[]; waiting: WaitingQueues | null; decidesNothing: boolean };

const PRIO: Record<string, number> = { high: 0, normal: 1, low: 2 };
const byTurn = (a: LaneQueue, b: LaneQueue) => (PRIO[a.priority] ?? 3) - (PRIO[b.priority] ?? 3) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * The queues torca made at the upgrade, all alike (one per route, normal, weight 1, no limit): torca then keeps the
 * rule from before queues ("rule: projects"), so the queues decide nothing. The Bridge does not send the rule
 * (docs/ticket-queues.md "When the queue rule starts"), so this is read from the queues; a change undone later looks
 * the same here, though torca has switched to the queue rule.
 */
export function decidesNothing(queues: LaneQueue[]): boolean {
  const live = queues.filter(isOpen);
  return live.length > 0 && live.every((q) => q.priority === "normal" && q.weight === 1 && q.maxRunning === null && q.route !== null);
}

/**
 * The lane's status word and why it cannot start. Paused and at limit come first, in the Bridge's words when it gave
 * them. Else, when the queue has ready tickets and the plan places none of them (`planKnown`), the reason is the counts per
 * code, whether something runs or not; the word is "running" when something of the queue runs on a machine, else "waiting".
 */
function laneState(q: LaneQueue, counts: LaneCount[], machineWait: number, planKnown: boolean): { status: string; why: string | null; whyFull: string | null; nothingCanStart: boolean } {
  const waiting = counts.filter((c) => !c.inLine);
  const said = (codes: string[]) => waiting.find((c) => c.code !== null && codes.includes(c.code) && c.reason)?.reason ?? null;
  const none = { whyFull: null, nothingCanStart: false };
  if (q.paused) return { status: "paused", why: said(["paused"]) ?? `paused: queue ${q.name}`, ...none };
  if (q.ready > 0 && q.maxRunning !== null && q.running >= q.maxRunning) return { status: "at limit", why: said(["cap"]) ?? `queue ${q.name} is at its limit of ${q.maxRunning}`, ...none };
  // needs attention comes after paused and at limit; what else the lane says about waiting stays
  const attention = q.needsAttention === true;
  const onMachine = Math.max(0, q.running - machineWait);
  const inLine = counts.filter((c) => c.inLine).reduce((n, c) => n + c.n, 0);
  const out = waiting.reduce((n, c) => n + c.n, 0);
  const w = planKnown && q.ready > 0 && inLine === 0 && out > 0 ? waitingWhy(waiting) : null;
  if (w) return { status: attention ? statusWord(q) : onMachine > 0 ? "running" : "waiting", why: w.short, whyFull: w.full, nothingCanStart: true };
  if (attention) return { status: statusWord(q), why: null, ...none };
  if (machineWait > 0 && onMachine === 0) return { status: "waiting", why: null, ...none };
  return { status: onMachine > 0 ? "running" : q.ready > 0 ? "ready" : "idle", why: null, ...none };
}

/**
 * Lanes per Bridge, each Bridge whole and never mixed by position. Columns are the places of the first `places` planned
 * tickets still ready (a gap left by a ticket that started or went is closed); each column is labelled with the plan's
 * own position. Lanes: the live queues by priority then name, then one lane per queue id the tickets name that the copy
 * has no live queue for. Live queues with only held tickets go to `waiting` (most recently changed first), those with
 * nothing at all to neither.
 */
export function lanesOf(o: { queues: LaneQueue[]; tickets: LaneTicket[]; counts: LaneCount[]; bridges: { id: string; name: string }[]; places?: number; waiting?: LaneWaiting[]; /** false: the plan is too old or missing, its codes say nothing */ planKnown?: boolean }): LaneGroup[] {
  const places = o.places ?? LANE_PLACES;
  const ids = [...new Set([...o.bridges.map((b) => b.id), ...o.queues.map((q) => q.bridgeId), ...o.tickets.map((t) => t.bridgeId), ...(o.waiting ?? []).map((t) => t.bridgeId)])];
  const name = (id: string) => (o.bridges.length > 1 ? (o.bridges.find((b) => b.id === id)?.name ?? id) : null);
  return ids
    .map((bridgeId): LaneGroup => {
      const qs = o.queues.filter((q) => q.bridgeId === bridgeId);
      const live = qs.filter(isOpen).filter(isShown).sort(byTurn);
      const shown = o.tickets.filter((t) => t.bridgeId === bridgeId && t.rank <= places).sort((a, b) => a.rank - b.rank);
      const columns = shown.map((t) => t.position);
      const counts = o.counts.filter((c) => c.bridgeId === bridgeId);
      const chipsOf = (queue: string | null) => shown.filter((t) => t.queue === queue).map((t) => ({ col: t.rank, place: t.position, id: t.id, title: t.title, startsAt: t.startsAt }));
      const waits = (o.waiting ?? []).filter((t) => t.bridgeId === bridgeId);
      const waitsOf = (queue: string | null) => waits.filter((t) => t.queue === queue).map((t) => ({ id: t.id, title: t.title }));
      const inLineOf = (queue: string | null) => counts.filter((c) => c.queue === queue && c.inLine).reduce((n, c) => n + c.n, 0);
      const all: Lane[] = live.map((q) => {
        const mine = counts.filter((c) => c.queue === q.id);
        const chips = chipsOf(q.id);
        const machineWait = waitsOf(q.id);
        const s = laneState(q, mine, machineWait.length, o.planKnown ?? true);
        return {
          key: `${bridgeId}/${q.id}`, bridgeId, id: q.id, name: q.name, priority: q.priority, status: s.status, running: q.running, limit: q.maxRunning, ready: q.ready, held: q.held,
          chips, more: Math.max(0, inLineOf(q.id) - chips.length), why: s.why, whyFull: s.whyFull, nothingCanStart: s.nothingCanStart, machineWait, nothingReady: q.ready === 0,
          attention: q.needsAttention ? attentionLine(q) : null,
        };
      });
      // full lane: running, ready, placed, paused or needing attention. Held only: the waiting line. Nothing at all: not on this card.
      const lanes = all.filter((l, i) => live[i].paused || live[i].needsAttention === true || l.running! > 0 || l.machineWait.length > 0 || l.ready > 0 || l.chips.length > 0 || l.more > 0);
      const heldOnly = live.map((q, i) => ({ q, l: all[i] })).filter(({ q, l }) => !lanes.includes(l) && q.held > 0);
      heldOnly.sort((a, b) => (Date.parse(b.q.changedAt ?? "") || 0) - (Date.parse(a.q.changedAt ?? "") || 0) || byTurn(a.q, b.q));
      const waiting = heldOnly.length ? { queues: heldOnly.length, held: heldOnly.reduce((n, x) => n + x.q.held, 0), lanes: heldOnly.map((x) => x.l) } : null;
      // tickets of a queue the copy has no live queue for: one lane each, after the others
      const liveIds = new Set(live.map((q) => q.id));
      const strays = [...new Set([...counts.map((c) => c.queue), ...shown.map((t) => t.queue), ...waits.map((t) => t.queue)])].filter((id) => id === null || !liveIds.has(id));
      for (const id of strays.sort((a, b) => (a === null ? 1 : b === null ? -1 : a < b ? -1 : a > b ? 1 : 0))) {
        const chips = chipsOf(id);
        const ready = counts.filter((c) => c.queue === id).reduce((n, c) => n + c.n, 0);
        const gone = qs.find((q) => q.id === id);
        lanes.push({
          key: `${bridgeId}/${id ?? ""}`, bridgeId, id: null, name: gone ? gone.name : id ?? "no queue", priority: null, status: gone ? (gone.deletedAt ? "deleted" : "closed") : "unknown", running: null, limit: null, ready, held: null,
          chips, more: Math.max(0, inLineOf(id) - chips.length), why: null, whyFull: null, nothingCanStart: false, machineWait: waitsOf(id), nothingReady: ready === 0, attention: null,
        });
      }
      return { bridgeId, bridge: name(bridgeId), columns, lanes, waiting, decidesNothing: decidesNothing(qs) };
    })
    .filter((g) => g.lanes.length > 0 || g.waiting !== null || o.queues.some((q) => q.bridgeId === g.bridgeId && isOpen(q)));
}
