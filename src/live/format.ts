import type { Stage } from "@/ui/stages";

/** torca JobPhase → the five steps of the stage track. */
export function stageOf(phase: string | null): { stage: Stage; word: string } | null {
  switch (phase) {
    case "submitted":
    case "accepted":
      return { stage: "claimed", word: phase };
    case "preparing":
      return { stage: "preparing", word: "preparing" };
    case "agent_running":
      return { stage: "agent", word: "agent" };
    case "verifying":
      return { stage: "verifying", word: "verifying" };
    case "publishing":
    case "reported":
      return { stage: "publishing", word: phase };
    default:
      return null;
  }
}

/** Ticket and run states as the UI's status words (status.tsx). */
export function word(state: string): string {
  return { in_review: "in review", completed: "done", agent_running: "agent" }[state] ?? state.replace(/_/g, " ");
}

export function dur(s: number | null | undefined): string | undefined {
  if (s === null || s === undefined) return undefined;
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} s` : ""}`.trim();
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

export const usdOf = (n: number | null | undefined) => (n === null || n === undefined ? undefined : `$${n.toFixed(2)}`);

/** Seconds since a date, from the request's own clock. */
export const ageS = (d: Date | null, now: Date) => (d ? Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000)) : null);

export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : undefined);

/** "#126" from a ticket id; PR number from its URL. */
export const prNo = (url: string | null) => (url ? `#${url.split("/").pop()}` : undefined);

type Guards = { name: string; ok: boolean; detail: string | null }[];
/** Checks that only warn: a host keeps taking work when they fail. */
const SOFT_GUARDS = ["forge_tokens", "code_store", "tools"];
const GUARD_WORDS: Record<string, string> = {
  memory_free: "low memory",
  disk_free: "low disk space",
  prefect: "Prefect not reachable",
  scratch: "work folder not writable",
  git: "git missing",
  version: "torca version too old",
};

/** Why a host that reports takes no work: a short text and the host's own detail. Undefined while it takes work. */
export function whyNoWork(h: { accepting: boolean; draining: boolean; guards: Guards }): { pause: boolean; text: string; detail?: string } | undefined {
  if (h.accepting || h.draining) return undefined;
  const failed = h.guards.filter((g) => !g.ok && !SOFT_GUARDS.includes(g.name));
  const g = failed.find((x) => x.name === "pause") ?? failed[0];
  if (!g) return { pause: false, text: "no reason reported" };
  const text = g.name === "pause" ? "paused" : (GUARD_WORDS[g.name] ?? `check failed: ${g.name.replace(/[_:]/g, " ")}`);
  return { pause: g.name === "pause", text, detail: g.detail ?? undefined };
}

/**
 * The commands a host lacks for its routes, from its own check `tools` ("missing: bun, psql (route web)").
 * Undefined when the host reports no such check: the Bridge names no tools, or the worker is older.
 */
export function toolsOf(h: { guards: Guards }): { ok: boolean; text: string } | undefined {
  const g = h.guards.find((x) => x.name === "tools");
  return g && { ok: g.ok, text: g.ok ? "all present" : (g.detail ?? "some missing") };
}

/** The tracker name torca gives the merger's own test runs: `<Bridge>:merger:<project>.<head|bisect|…>.<commit>:r<n>`. */
const MERGER_RUN = /:merger:(.+)\.[a-z_]+\.([0-9a-f]{7,40}):r\d+$/;

/**
 * What a run is for, in the two lines every slot has: `#ticket` and its project. A test run of the merger has no ticket:
 * it says "merge test", with the project and commit from its key. Never "#?".
 */
export function runName(r: { ticketId: number | null; project: string | null; title?: string | null; jobKey: string }): { key: string; project: string | null; title: string | null } {
  if (r.ticketId !== null) return { key: `#${r.ticketId}`, project: r.project, title: r.title ?? null };
  const m = MERGER_RUN.exec(r.jobKey);
  if (m) return { key: "merge test", project: r.project ?? m[1], title: `Test of ${m[1]} at ${m[2].slice(0, 7)}, started by the merger` };
  return { key: "no ticket", project: r.project, title: r.title ?? null };
}

/**
 * A host's status word, the same everywhere (pages, map, filters, sorting and the API). One word for everything that
 * holds new work back on purpose: "paused", whether a person or torca paused it or it is draining (the reason is
 * `hostWhy`, src/live/host-load.ts). "no new work" is a failed check (memory, disk, …). Offline wins over all.
 */
export function hostWord(h: { stale: boolean; runners: { authenticated: boolean | null }[]; draining: boolean; accepting: boolean; slotsUsed: number; guards: Guards; pause?: unknown }) {
  if (h.stale) return "offline";
  if (h.runners.some((r) => r.authenticated === false)) return "not logged in";
  if (h.draining) return "paused";
  if (!h.accepting) return whyNoWork(h)?.pause || h.pause ? "paused" : "no new work";
  return h.slotsUsed > 0 ? "running" : "idle";
}

/** The status words that sort first and draw a dashed wire: a host that needs someone's eye. */
export const HOST_PROBLEM_WORDS: readonly string[] = ["offline", "not logged in", "paused", "no new work"];

/**
 * A time as the app shows it everywhere (`When`, src/ui/kit.tsx): "45 s ago", "12 min ago", "3 h ago", "in 3 h",
 * "5 Jan 2027" from a week on. `now` is an ISO time or a Date.
 */
export function whenText(iso: string, now: string | Date): string {
  const s = Math.round((new Date(now).getTime() - new Date(iso).getTime()) / 1000);
  const future = s < 0;
  const a = Math.abs(s);
  let text: string;
  if (a < 60) text = future ? "in under a minute" : `${a} s ago`;
  else if (a < 3600) text = `${Math.floor(a / 60)} min`;
  else if (a < 86400) text = `${Math.floor(a / 3600)} h`;
  else if (a < 7 * 86400) text = `${Math.floor(a / 86400)} d`;
  else text = new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  if (a >= 60 && a < 7 * 86400) text = future ? `in ${text}` : `${text} ago`;
  return text;
}

/* ---------- where a ticket came from, and the sets it is in ---------- */

/** Said once near every "n of m done". */
export const COUNT_NOTE = "Counts only tickets torca has received; the tracker may have more.";

/** The `source` of a ticket as the API gives it; null when every part is empty. Takes a ticket row. */
export function sourceOf(t: {
  sourceSystem: string | null; sourceType: string | null; sourceId: string | null; sourceKey: string | null;
  sourceParent: string | null; sourceUrl: string | null; sourceRev: string | null;
}) {
  const s = { system: t.sourceSystem, id: t.sourceId, key: t.sourceKey, type: t.sourceType, parent: t.sourceParent, url: t.sourceUrl, rev: t.sourceRev };
  return Object.values(s).some((v) => v !== null) ? s : null;
}

/** Only web links become links: the URL is data from outside the app. */
export const webHref = (url: string | null | undefined) => (url && /^https?:\/\//i.test(url) ? url : undefined);

/** "task APP-12.1": the type and the key (or id); the system when that is all there is. Empty = nothing to show. */
export function sourceText(s: { system: string | null; id: string | null; key: string | null; type: string | null } | null) {
  if (!s) return undefined;
  return [s.type, s.key ?? s.id].filter(Boolean).join(" ") || s.system || undefined;
}

/** Everything the source says, for a hover: "acme · task · APP-12.1". */
export const sourceFull = (s: { system: string | null; id: string | null; key: string | null; type: string | null } | null) =>
  s ? [s.system, s.type, s.key ?? s.id].filter(Boolean).join(" · ") || undefined : undefined;

/** A group or release as the side panel names it: its key, URL-encoded; `@<Bridge id>` follows when the key is on several Bridges. */
export const setId = (key: string, bridgeId?: string) => `${encodeURIComponent(key)}${bridgeId ? `@${bridgeId}` : ""}`;
export function parseSetId(id: string): { key: string; bridgeId?: string } {
  const m = /^(.*)@([0-9a-f-]{36})$/i.exec(id);
  const enc = m ? m[1] : id;
  let key = enc;
  try {
    key = decodeURIComponent(enc);
  } catch {
    // a hand-made link with a bad escape: use the text as it is
  }
  return { key, bridgeId: m?.[2] };
}

/** The worker a `?open=host-…` value names: its name, and its Bridge when the value has one (two Bridges can share a name). */
export function findHost<H extends { name: string; bridge_id: string }>(hosts: H[], id: string): H | undefined {
  const { key, bridgeId } = parseSetId(id);
  return hosts.find((h) => h.name === key && (!bridgeId || h.bridge_id === bridgeId));
}

/** "7 of 9 done" (m = tickets that are not cancelled). */
export const doneText = (done: number, tickets: number) => `${done} of ${tickets} done`;

