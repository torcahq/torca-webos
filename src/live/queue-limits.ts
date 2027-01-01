/**
 * What the Queues list says about a queue besides its counts: whether it is paused (by its own flag or by a pause that
 * names it), at its limit, over a budget, and the route with runs that have not started. Plain functions, no React and
 * no database: tests run them with Node.
 *
 * A pause or a budget names its scope as the Bridge writes it; `queue:<name or id>` is a queue's. Anything else
 * (`host:…`, `project:…`, nothing) is not a queue's: it stays in the Pauses and Budgets sections only.
 */
export type BudgetLike = { scope: string; window: string; jobs: number; max_jobs: number | null; usd: number; max_usd: number | null; reached: boolean; resumes_at: string | null };
export type PauseLike = { scope?: string; reason?: string; since?: string; until?: string | null; active?: unknown };
export type RouteLike = { route: string; unstarted: number; seenAt: string | null };
type Q = { id: string; name: string; route?: string | null; paused: boolean; running: number; maxRunning: number | null; deletedAt?: string | null; closedAt?: string | null; isDefault?: boolean };

const key = (s: string) => s.trim().toLowerCase();

/** Whether a scope string names this queue. */
export function scopeNames(scope: string | undefined | null, q: { id: string; name: string }): boolean {
  const m = /^queue:(.+)$/i.exec(scope?.trim() ?? "");
  return m !== null && (key(m[1]) === key(q.name) || key(m[1]) === key(q.id));
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** The queue's budget as one line, and whether it is reached (the first reached one wins); null when no budget names it. */
export function budgetOf(q: { id: string; name: string }, budgets: BudgetLike[]): { text: string; reached: boolean; resumesAt: string | null } | null {
  const own = budgets.filter((b) => scopeNames(b.scope, q));
  if (!own.length) return null;
  const b = own.find((x) => x.reached) ?? own[0];
  const parts = [b.max_usd === null ? null : `${usd(b.usd)} of ${usd(b.max_usd)}`, b.max_jobs === null ? null : `${b.jobs} of ${b.max_jobs} jobs`].filter((x): x is string => x !== null);
  return { text: `${parts.join(" · ") || "no limit"} · ${b.window}`, reached: b.reached, resumesAt: b.resumes_at };
}

/** The pause in force that names the queue, if any (one that has run out is sent with `active: false`). */
export const pauseOf = (q: { id: string; name: string }, pauses: PauseLike[]) => pauses.find((p) => p.active !== false && scopeNames(p.scope, q)) ?? null;

/** Running jobs have reached the limit (a queue without a limit never does). */
export const atLimit = (q: Pick<Q, "running" | "maxRunning">) => q.maxRunning !== null && q.running >= q.maxRunning;

/** The states a queue can be in at once; the list shows each in its own slot. */
export function queueStates(q: Q, budget: { reached: boolean } | null, pause: unknown | null) {
  return { closed: Boolean(q.deletedAt || q.closedAt), paused: q.paused || pause !== null, atLimit: atLimit(q), overBudget: Boolean(budget?.reached), isDefault: Boolean(q.isDefault) };
}

/** The runs not started on the queue's route (a route with none has no line), or null. */
export function routeLineOf(q: { route?: string | null }, routes: RouteLike[]): RouteLike | null {
  if (!q.route) return null;
  const r = routes.find((x) => x.route === q.route);
  return r && r.unstarted > 0 ? r : null;
}

/** Routes with runs not started that no queue claims: they keep a line of their own. */
export const unclaimedRoutes = (queues: { route?: string | null }[], routes: RouteLike[]) => routes.filter((r) => r.unstarted > 0 && !queues.some((q) => q.route === r.route));

/* ---------- the status word, needs attention (torca 1.10) ---------- */

export type StatusQ = {
  waiting?: boolean; deletedAt?: string | null; closedAt?: string | null; paused: boolean; pause?: unknown | null;
  running: number; ready: number; maxRunning: number | null; needsAttention?: boolean;
};

/**
 * The one status word of a queue, in the list, the lane, the panel and the page. Order: paused, at limit, needs attention,
 * then today's (running, ready, idle). "At limit" counts only while something is ready to start: a queue at its limit
 * with nothing ready waits for nothing. A queue not yet made, deleted or closed says so first.
 */
export function statusWord(q: StatusQ): string {
  if (q.waiting) return "waiting";
  if (q.deletedAt) return "deleted";
  if (q.closedAt) return "closed";
  if (q.paused || q.pause) return "paused";
  if (q.ready > 0 && atLimit(q)) return "at limit";
  if (q.needsAttention) return "needs attention";
  return q.running > 0 ? "running" : q.ready > 0 ? "ready" : "idle";
}

/** "3 blocked · 2 stuck behind them"; null when neither count is above 0 (or the Bridge sent none). */
export function attentionLine(q: { blocked?: number | null; stuck?: number | null }): string | null {
  const b = q.blocked ?? 0;
  const s = q.stuck ?? 0;
  const parts = [b > 0 ? `${b} blocked` : null, s > 0 ? `${s} stuck${b > 0 ? " behind them" : ""}` : null].filter((x): x is string => x !== null);
  return parts.length ? parts.join(" · ") : null;
}

/** The queue's blocked tickets: its name stands for one queue on each Bridge, as everywhere. */
export const blockedHref = (q: { name: string }) => `/tickets?state=blocked&queue=${encodeURIComponent(q.name)}`;

/** A count the Bridge may not have sent: a dash, never 0. */
export const countOrDash = (n: number | null | undefined) => (typeof n === "number" ? String(n) : "—");
