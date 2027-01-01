/**
 * The plain rules of a queue's progress: which ticket states count as which part of the bar, the filter chips of a
 * queue's page, the sentence "what needs doing" of a list row, and the three groups of the queue list. No React and no
 * database, so `npm run test:api` checks them with Node.
 *
 * A queue is one piece of work. Its tickets are counted by state in the database (src/db/queue-view.ts); this file only
 * turns those counts into words. Cancelled tickets are never part of "n of m done" (m = tickets that are not cancelled,
 * docs/ui-rules.md, "Ticket source, groups and releases") and are shown apart.
 */

/** The parts of the progress bar, in the order they are drawn: finished work first, what needs a person last. */
export const SEGMENTS = ["done", "review", "running", "ready", "held", "blocked", "other"] as const;
export type Segment = (typeof SEGMENTS)[number];

/** A ticket state as a part of the bar; `cancelled` is not a part of it. */
export function segmentOf(state: string): Segment | "cancelled" {
  switch (state) {
    case "done":
    case "completed":
      return "done";
    case "in_review":
      return "review";
    case "claimed":
    case "running":
      return "running";
    case "ready":
    case "retry":
      return "ready";
    case "held":
      return "held";
    case "blocked":
      return "blocked";
    case "cancelled":
      return "cancelled";
    default:
      return "other";
  }
}

/** The words of each part: the legend, the chips and the bar's own description. */
export const SEGMENT_LABEL: Record<Segment | "cancelled", string> = {
  done: "Done", review: "In review", running: "Running", ready: "Ready", held: "Held", blocked: "Blocked", other: "Other", cancelled: "Cancelled",
};
/** The colour of each part: the soft chart tokens, always next to a word. */
export const SEGMENT_COLOR: Record<Segment, string> = {
  done: "var(--color-chart-ok)", review: "var(--color-chart-1)", running: "var(--color-chart-3)", ready: "var(--color-slate-b)", held: "var(--color-chart-2)", blocked: "var(--color-chart-failed)", other: "var(--color-chart-rest)",
};

export type Counts = Record<Segment | "cancelled", number>;
export const emptyCounts = (): Counts => ({ done: 0, review: 0, running: 0, ready: 0, held: 0, blocked: 0, other: 0, cancelled: 0 });

/** Counts by ticket state (as the database groups them) → counts by part. */
export function countsOf(byState: Record<string, number>): Counts {
  const c = emptyCounts();
  for (const [state, n] of Object.entries(byState)) c[segmentOf(state)] += n;
  return c;
}

/** m of "n of m done": every ticket that is not cancelled. */
export const totalOf = (c: Counts) => SEGMENTS.reduce((n, s) => n + c[s], 0);
/** Every ticket of the queue, cancelled ones too. */
export const everyOf = (c: Counts) => totalOf(c) + c.cancelled;
/** Tickets that wait for a person: stopped, or held for approval. */
export const needsOf = (c: Counts) => c.blocked + c.held;
/** "4 of 13 done" */
export const doneLine = (c: Counts) => `${c.done} of ${totalOf(c)} done`;

/** The bar's description for a screen reader: "13 tickets: 4 done, 2 in review …" */
export function barLabel(c: Counts): string {
  const total = totalOf(c);
  const parts = SEGMENTS.filter((s) => c[s] > 0).map((s) => `${c[s]} ${SEGMENT_LABEL[s].toLowerCase()}`);
  return `${total} ticket${total === 1 ? "" : "s"}${parts.length ? `: ${parts.join(", ")}` : ""}`;
}

/* ---------- the list's three groups ---------- */

export type Group = "needs" | "working" | "finished";
/** How long a finished queue stays in the list. */
export const FINISHED_DAYS = 7;

/**
 * Where a queue stands in the list. A stopped or held ticket puts it under "Needs you", whatever else runs. A queue whose
 * tickets are all done is "Finished" for a week after its last change (and is left out after that). Else "Working": also a
 * queue with no ticket yet. `null`: nothing to show (finished long ago).
 */
export function groupOf(c: Counts, lastChange: Date | null, now: Date): Group | null {
  if (needsOf(c) > 0) return "needs";
  const total = totalOf(c);
  if (total > 0 && c.done === total) return lastChange && now.getTime() - lastChange.getTime() > FINISHED_DAYS * 86_400_000 ? null : "finished";
  return "working";
}

/**
 * What needs doing, in words, for the list: a person first (stopped, held), then what is going on, then what is left.
 * `tone` says how to draw it; the words and the leading mark carry the meaning, never the colour alone.
 */
export function needsLine(c: Counts, paused: boolean): { text: string; tone: "needs" | "plain" } {
  if (c.blocked > 0) return { text: `✕ ${c.blocked} stopped${c.held ? ` · ${c.held} held` : ""}`, tone: "needs" };
  if (c.held > 0) return { text: `✕ ${c.held} wait${c.held === 1 ? "s" : ""} for approval`, tone: "needs" };
  if (paused) return { text: "Paused", tone: "plain" };
  const total = totalOf(c);
  if (total > 0 && c.done === total) return { text: "All done", tone: "plain" };
  if (c.running > 0) return { text: `${c.running} running`, tone: "plain" };
  if (c.review > 0) return { text: `${c.review} in review`, tone: "plain" };
  if (c.ready > 0) return { text: `${c.ready} ready to start`, tone: "plain" };
  return { text: total === 0 ? "No tickets yet" : "Nothing to do now", tone: "plain" };
}

/* ---------- the queue page's state filter ---------- */

export const FILTERS = ["needs", "running", "review", "ready", "done", "cancelled", "other"] as const;
export type Filter = (typeof FILTERS)[number];
export const filterOf = (v: string | undefined): Filter | null => (FILTERS.includes(v as Filter) ? (v as Filter) : null);
export const FILTER_LABEL: Record<Filter, string> = { needs: "Needs you", running: "Running", review: "In review", ready: "Ready", done: "Done", cancelled: "Cancelled", other: "Other" };

/** The ticket states a filter keeps, as the database knows them. */
export const STATES_OF: Record<Filter, string[]> = {
  needs: ["blocked", "held"],
  running: ["claimed", "running"],
  review: ["in_review"],
  ready: ["ready", "retry"],
  done: ["done", "completed"],
  cancelled: ["cancelled"],
  other: [],
};
/** Every state some other filter names: `other` is what none of them names. */
export const KNOWN_STATES = Object.values(STATES_OF).flat();

/** How many tickets each chip shows. */
export function filterCounts(c: Counts): Record<Filter, number> {
  return { needs: needsOf(c), running: c.running, review: c.review, ready: c.ready, done: c.done, cancelled: c.cancelled, other: c.other };
}

/* ---------- a ticket's row on the queue page ---------- */

/** One ticket row's "why / what happens next" slot: the Bridge's own reason when it has one, else words from the state. */
export function nextLine(t: { state: string; afterIds: number[]; prUrl: string | null; machine: string | null; reason: string | null; position: number | null }, doneIds: ReadonlySet<number> = new Set()): string | null {
  const seg = segmentOf(t.state);
  const waitingFor = t.afterIds.filter((id) => !doneIds.has(id));
  switch (seg) {
    case "blocked":
      return "Stopped: needs you";
    case "held":
      return "Waits for your approval";
    case "running":
      return t.machine ? `On ${t.machine}` : "Waiting for a machine";
    case "review":
      return t.prUrl ? "Pull request waiting" : "Waiting for review";
    case "ready":
      return t.reason ?? (waitingFor.length ? `After ${waitingFor.slice(0, 3).map((i) => `#${i}`).join(", ")}${waitingFor.length > 3 ? " …" : ""}` : t.position !== null ? "In line to start" : "Ready to start");
    case "done":
      return "Finished";
    case "cancelled":
      return "Cancelled";
    default:
      return null;
  }
}

/* ---------- grouping the list ---------- */

/** What the grouping needs of a queue: its facts and what its tickets count. */
export type GroupInput = {
  id: string; name: string; bridge?: string | null; tags: string[]; paused: boolean; priority: string; changedAt: string | null;
  progress?: { byState: Record<string, number>; about: string | null; lastChange: string | null };
};
/** A queue as a row of the list. */
export type ListQueue = { id: string; name: string; bridge?: string | null; tags: string[]; paused: boolean; counts: Counts; about: string | null; lastChange: string | null };

/**
 * The list's three groups: Needs you (newest change first), Working (priority, then newest change), Finished (newest
 * first). The last change is the newest change of a ticket, else the queue's own. A finished queue older than 7 days is left out.
 */
export function groupQueues(queues: GroupInput[], now: Date): Record<Group, ListQueue[]> {
  const out: Record<Group, (ListQueue & { priority: string })[]> = { needs: [], working: [], finished: [] };
  for (const q of queues) {
    const counts = countsOf(q.progress?.byState ?? {});
    const last = q.progress?.lastChange ?? q.changedAt;
    const g = groupOf(counts, last ? new Date(last) : null, now);
    if (g) out[g].push({ id: q.id, name: q.name, bridge: q.bridge, tags: q.tags, paused: q.paused, counts, about: q.progress?.about ?? null, lastChange: last, priority: q.priority });
  }
  const at = (x: ListQueue) => (x.lastChange ? Date.parse(x.lastChange) : 0);
  const rank = (p: string) => (p === "high" ? 0 : p === "normal" ? 1 : p === "low" ? 2 : 3);
  for (const g of ["needs", "finished"] as const) out[g].sort((a, b) => at(b) - at(a) || a.name.localeCompare(b.name));
  out.working.sort((a, b) => rank(a.priority) - rank(b.priority) || at(b) - at(a) || a.name.localeCompare(b.name));
  return out;
}
