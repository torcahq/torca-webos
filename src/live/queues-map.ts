/**
 * The plain rules of the queue screens, no React and no database: when a forecast is old, what "about when" says, which
 * torca version a Bridge needs and the torca command of each change. Node runs this file directly in tests.
 */

/** The first torca release that sends `plan`. */
export const PLAN_VERSION = "1.5.4";
/** The last torca release that sends no `tqueue`: the first one that does is the release after it, whatever its number. */
export const LAST_WITHOUT_QUEUES = "1.5.4";

/** `a` is at least `b` (dotted numbers; anything after the numbers, as in `1.6.0rc1`, is ignored). Unknown: false. */
export function versionAtLeast(a: string | null | undefined, b: string): boolean {
  if (!a) return false;
  const n = (v: string) => (/^\d+(\.\d+)*/.exec(v.trim())?.[0] ?? "").split(".").filter(Boolean).map(Number);
  const x = n(a);
  const y = n(b);
  if (!x.length) return false;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}

export type PlanState = "live" | "old" | "offline" | "too-old" | "none";

/**
 * What the counts strip says about the forecast. `offline` wins (nothing is live), then a Bridge too old to send a plan,
 * then a plan the Bridge itself marks `old` (a later pass could not work one out). The age of `at` alone says nothing:
 * the plan is sent again only when its picture changes. `none`: a new enough Bridge has not sent a plan yet.
 */
export function planState(o: { offline: boolean; heads: { old: boolean }[]; versions: (string | null)[]; anyPlan: boolean }): PlanState {
  if (o.offline) return "offline";
  if (!o.anyPlan && o.versions.length > 0 && o.versions.every((v) => v !== null && !versionAtLeast(v, PLAN_VERSION))) return "too-old";
  if (!o.heads.length) return "none";
  return o.heads.some((h) => h.old) ? "old" : "live";
}

export type QueuesState = "live" | "offline" | "too-old" | "none";

/**
 * What /queues says. torca 1.5.4 sends a plan but no queues, so the plan is no sign of queues; every later Bridge sends
 * at least its default queue. `none`: a new enough Bridge (or one of unknown version) has not sent its queues yet.
 */
export function queuesState(o: { offline: boolean; anyQueues: boolean; versions: (string | null)[] }): QueuesState {
  if (o.offline) return "offline";
  if (o.anyQueues) return "live";
  return o.versions.length > 0 && o.versions.every((v) => v !== null && versionAtLeast(LAST_WITHOUT_QUEUES, v)) ? "too-old" : "none";
}

/** "~12 min", "~1 h 05 min", "now"; "—" when the start is not known. A forecast, rounded to the minute. */
export function aboutWhen(startsAt: Date | string | null | undefined, now: Date): string {
  if (!startsAt) return "—";
  const t = typeof startsAt === "string" ? Date.parse(startsAt) : startsAt.getTime();
  if (Number.isNaN(t)) return "—";
  const min = Math.round((t - now.getTime()) / 60_000);
  if (min <= 0) return "now";
  if (min < 60) return `~${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `~${h} h ${String(m).padStart(2, "0")} min` : `~${h} h`;
}

/** In use: neither deleted nor closed. Only these stand in a list of queues, a filter or a form. */
export const isOpen = (q: { deletedAt?: Date | string | null; closedAt?: Date | string | null }) => !q.deletedAt && !q.closedAt;

/**
 * Whether a queue stands in the lists. The default queue has no mark and no special place: a record with `default` true is a
 * row like any other, and only while it has unfinished tickets (running, ready, held, in review or blocked).
 */
export const isShown = (q: { isDefault?: boolean; running: number; ready: number; held: number; inReview?: number | null; blocked?: number | null }) =>
  !q.isDefault || q.running + q.ready + q.held + (q.inReview ?? 0) + (q.blocked ?? 0) > 0;

/** "5 d 3 h left" until a deleted queue can no longer be restored (7 days after `deleted_at`). */
export function restoreLeft(deletedAt: Date | string, now: Date): string {
  const end = (typeof deletedAt === "string" ? Date.parse(deletedAt) : deletedAt.getTime()) + 7 * 86_400_000;
  const h = Math.floor((end - now.getTime()) / 3_600_000);
  if (h < 1) return "less than an hour left";
  return h >= 24 ? `${Math.floor(h / 24)} d ${h % 24} h left` : `${h} h left`;
}

/**
 * A queue inside a shell command. The name comes from the Bridge and ends in someone's terminal, so it is used only when
 * it is a name torca itself allows (no quote, space, control character or leading `-`); else its id, checked at ingest.
 */
export const queueWord = (q: { id: string; name: string }) => (/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(q.name) ? q.name : q.id);

type Q = { id: string; name: string };
/**
 * The torca commands the screens offer to copy (docs/ticket-queues.md, docs/cloud.md of torca). Each works as pasted:
 * never a `<placeholder>` in it (a shell reads that as a file). One that ends in an option waits for its value, which
 * `CommandCopy` names beside it (`then`).
 */
const HOST_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
export const COMMANDS = {
  approve: (id: number | string) => `torca ticket approve ${id}`,
  hold: (id: number | string) => `torca ticket hold ${id}`,
  priority: (id: number | string) => `torca ticket set ${id} --priority high`,
  moveTop: (id: number | string) => `torca ticket move ${id} --top`,
  moveBottom: (id: number | string) => `torca ticket move ${id} --bottom`,
  moveBefore: (id: number | string, before: number | string) => `torca ticket move ${id} --before ${before}`,
  priorityTo: (id: number | string, p: string | number) => `torca ticket set ${id} --priority ${p}`,
  /** null for a host name a request could not carry: without a scope torca pauses, or resumes, everything */
  pauseHost: (host: string) => (HOST_WORD.test(host) ? `torca pause host:${host}` : null),
  resumeHost: (host: string) => (HOST_WORD.test(host) ? `torca resume host:${host}` : null),
  assignTicket: (q: Q) => `torca queue assign ${queueWord(q)} --ticket`,
  /** torca draws the name of a queue (two words) */
  newQueue: () => "torca queue add --priority normal",
  /** ends where the reader types the tag */
  tagAdd: (q: Q) => `torca queue tag add ${queueWord(q)}`,
  limit: (q: Q) => `torca queue set ${queueWord(q)} --max-running`,
  restore: (q: Q) => `torca queue restore ${queueWord(q)}`,
  reopen: (q: Q) => `torca queue reopen ${queueWord(q)}`,
  show: (q: Q) => `torca queue show ${queueWord(q)}`,
} as const;

/** A drain is ended on the machine itself; the Bridge has no request for it, so this is a command to copy, never a button. */
export const UNDRAIN_COMMAND = "torca worker drain --undrain";
