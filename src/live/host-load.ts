/**
 * A worker's load and settings, read from its `host` record (`torca.cloud/1`, src/ingest/cloud-1.json) as the Bridge
 * sent it, and the one line that says why a worker takes no work or has fewer slots than its maximum.
 *
 * Everything a worker sends is untrusted text: strings lose control and direction-changing characters and are cut to
 * a length; a number that is not what the contract says becomes "not reported" (null), never a guess. Records from
 * before a field existed simply lack it; `settings` is absent until the Bridge is upgraded.
 *
 * Plain relative imports only: the tests run this file directly with Node.
 */
import { dur, whenText, whyNoWork } from "./format.ts";

export type SettingName = "limit" | "slots_mode" | "busy_above_pct" | "resume_below_pct" | "min_free_disk_gb" | "min_free_ram_gb" | "start_step" | "start_settle_s" | "capabilities" | "allowed_repos";

export type HostLoad = {
  cpu_pct: number | null;
  mem_pct: number | null;
  memory_free_gb: number | null;
  memory_total_gb: number | null;
  busy: boolean | null;
  busy_reason: string | null;
  /** the configured maximum of slots; null when the worker does not report it */
  slots_max: number | null;
};

export type HostSettings = {
  limit: number;
  slots_mode: string | null;
  busy_above_pct: number | null;
  resume_below_pct: number | null;
  min_free_disk_gb: number | null;
  min_free_ram_gb: number | null;
  start_step: number | null;
  start_settle_s: number | null;
  capabilities: string[];
  allowed_repos: string[];
  /** names of the settings `host.toml` sets; the rest are defaults */
  from_file: string[];
};

/** More facts of a `host` record's data that the worker page shows. Null = not reported. */
export type HostFacts = {
  version: string | null;
  /** the worker's own clock at its last report (ISO time) */
  report_at: string | null;
  disk_total_gb: number | null;
  runners: { name: string; version: string | null; type: string | null }[];
};

export const NO_FACTS: HostFacts = { version: null, report_at: null, disk_total_gb: null, runners: [] };

export const NO_LOAD: HostLoad = { cpu_pct: null, mem_pct: null, memory_free_gb: null, memory_total_gb: null, busy: null, busy_reason: null, slots_max: null };

// control, format (direction marks, zero-width) and line/paragraph separator characters; built at run time because the
// project's compile target is older than property escapes
const CONTROL = new RegExp("[\\p{Cc}\\p{Cf}\\u2028\\u2029]+", "gu");

/** A string from a worker: no control or direction characters, one line, at most `max` characters. */
export function clean(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (!s) return null;
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown, min = 0, max = Infinity) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : null);
const int = (v: unknown, min = 0) => (typeof v === "number" && Number.isSafeInteger(v) && v >= min ? v : null);
const MAX_LIST = 100;
const list = (v: unknown, max = 200) => (Array.isArray(v) ? v.slice(0, MAX_LIST).flatMap((x) => clean(x, max) ?? []) : []);

/** The load facts of a `host` record's data; anything missing or out of range is null. */
export function loadOf(data: unknown): HostLoad {
  if (!isObj(data)) return NO_LOAD;
  return {
    cpu_pct: num(data.cpu_pct, 0, 100),
    mem_pct: num(data.mem_pct, 0, 100),
    memory_free_gb: num(data.memory_free_gb),
    memory_total_gb: num(data.memory_total_gb),
    busy: typeof data.busy === "boolean" ? data.busy : null,
    busy_reason: clean(data.busy_reason, 64),
    slots_max: int(data.slots_max),
  };
}

/** An ISO time from a worker as a string, or null. */
function iso(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** "2.1.4" out of "claude-agent-sdk 0.1.9, Claude Code 2.1.4": the version of the CLI that does the work; else the text as reported. */
export function cliVersion(v: string | null | undefined): string | null {
  if (!v) return null;
  return /\bClaude Code v?(\d[\w.+-]*)/.exec(v)?.[1] ?? v;
}

/** The version, report time, disk size and runner versions of a `host` record's data; anything missing or out of range is null. */
export function factsOf(data: unknown): HostFacts {
  if (!isObj(data)) return NO_FACTS;
  const runners = Array.isArray(data.runners) ? data.runners.slice(0, MAX_LIST).filter(isObj).flatMap((r) => {
    const name = clean(r.name, 64);
    return name ? [{ name, version: clean(r.version, 64), type: clean(r.type, 32) }] : [];
  }) : [];
  return { version: clean(data.version, 64), report_at: iso(data.report_at), disk_total_gb: num(data.disk_total_gb), runners };
}

/** A worker that has not reported for longer than this is offline: three of its 30 s report intervals. */
export const OFFLINE_AFTER_S = 90;

/**
 * Seconds since the worker made its last report, at `now`. From its own `report_at` when it sent one; else the age the
 * copy recorded plus the time since the copy was made. Null when neither is known. Computed at read time: a worker whose
 * Bridge stopped syncing keeps getting older.
 */
export function reportAgeNow(h: { reportAt: string | null; reportAgeS: number | null; seenAt: Date }, now: Date): number | null {
  if (h.reportAt) return Math.max(0, Math.round((now.getTime() - Date.parse(h.reportAt)) / 1000));
  if (h.reportAgeS === null) return null;
  return h.reportAgeS + Math.max(0, Math.round((now.getTime() - h.seenAt.getTime()) / 1000));
}

/**
 * Offline now: the copy already said so, or one of the two is silent.
 * - The worker: its last report was older than OFFLINE_AFTER_S when its Bridge last synced (`syncedAt`). Not at `now`:
 *   the copy is itself up to one push old, and a slow push must not make every worker look disconnected. Not at `seenAt`
 *   either: a record is sent only when it changed, so that time stops with the worker.
 * - Its Bridge: no sync for `copyStaleS` (the limit after which the Bridge is shown as offline), so nothing here is known.
 */
export function offlineNow(h: { stale: boolean; reportAt: string | null; reportAgeS: number | null; seenAt: Date; syncedAt: Date | null }, now: Date, copyStaleS: number): boolean {
  if (h.stale) return true;
  const known = h.syncedAt ?? h.seenAt;
  const age = reportAgeNow(h, known);
  if (age === null) return false;
  return age > OFFLINE_AFTER_S || now.getTime() - known.getTime() > copyStaleS * 1000;
}

/** The settings of a `host` record's data; null when the worker has not sent any (an older Bridge) or `limit` is not valid. */
export function settingsOf(data: unknown): HostSettings | null {
  const s = isObj(data) ? data.settings : null;
  if (!isObj(s)) return null;
  const limit = int(s.limit, 1);
  if (limit === null) return null;
  return {
    limit,
    slots_mode: clean(s.slots_mode, 32),
    busy_above_pct: num(s.busy_above_pct),
    resume_below_pct: num(s.resume_below_pct),
    min_free_disk_gb: num(s.min_free_disk_gb),
    min_free_ram_gb: num(s.min_free_ram_gb),
    start_step: int(s.start_step),
    start_settle_s: int(s.start_settle_s),
    capabilities: list(s.capabilities, 64),
    allowed_repos: list(s.allowed_repos),
    from_file: list(s.from_file, 64),
  };
}

/** Where a setting's value comes from: `host.toml` when its name is in `from_file`, else the default. The file key of
 * `slots_mode` is `slots`. */
export const originOf = (s: Pick<HostSettings, "from_file">, name: SettingName): "host.toml" | "default" => (s.from_file.includes(name === "slots_mode" ? "slots" : name) ? "host.toml" : "default");

/** The configured maximum of slots: what the worker reports as `slots_max`, else its `settings.limit`. One answer for the row, the panel and `hostWhy`. */
export const slotsMaxOf = (load: Pick<HostLoad, "slots_max">, settings: Pick<HostSettings, "limit"> | null): number | null => load.slots_max ?? settings?.limit ?? null;

/** The facts `hostWhy` reads; satisfied by a database row and by the API's host. */
export type WhyInput = {
  stale: boolean;
  draining: boolean;
  accepting: boolean;
  slotsUsed: number;
  slotsLimit: number;
  reportAgeS: number | null;
  /** the report's age at the time of reading (when known); the age when the copy was made is the fallback */
  ageNowS?: number | null;
  guards: { name: string; ok: boolean; detail: string | null }[];
  load: HostLoad;
  settings: HostSettings | null;
  /** the stored pause that holds this host (its own, or one of everything); null = none */
  pause?: HostPause | null;
  /** the time of reading, for "2 h ago"; the clock of the caller */
  now?: Date;
};

/** A stored pause (`PauseData`) as it applies to one host. Strings are cleaned; empty = null. */
export type HostPause = {
  by: string | null;
  since: string | null;
  until: string | null;
  auto_resume: boolean;
  note: string | null;
  reason: string | null;
  /** the pause is of everything, not of this host alone */
  all: boolean;
};

/** Scopes that mean everything: `torca pause` with no scope. */
const ALL_SCOPES = ["", "all", "*", "global", "everything"];

/**
 * The stored pause that holds `host`: its own (`host:<name>`) before one of everything; an inactive pause holds nothing.
 * Of several, the oldest. Null when none.
 */
export function pauseFor(host: string, pauses: readonly unknown[] | null | undefined): HostPause | null {
  const found: HostPause[] = [];
  for (const p of pauses ?? []) {
    if (!isObj(p) || p.active === false) continue;
    const scope = typeof p.scope === "string" ? p.scope.trim().toLowerCase() : "";
    const own = scope === `host:${host}`.toLowerCase();
    if (!own && !ALL_SCOPES.includes(scope)) continue;
    found.push({
      by: clean(p.set_by, 64) ?? clean(p.by, 64),
      since: iso(p.since),
      until: iso(p.until),
      auto_resume: p.auto_resume === true,
      note: clean(p.note, 140),
      reason: clean(p.reason, 140),
      all: !own,
    });
  }
  found.sort((a, b) => Number(a.all) - Number(b.all) || (a.since ?? "").localeCompare(b.since ?? ""));
  return found[0] ?? null;
}

/** Torca paused it: the pause resumes itself (`auto_resume`), or no person set it (a budget). */
export const pausedByTorca = (p: HostPause) => p.auto_resume || !p.by || /^(torca|budget|auto)/i.test(p.by);

/** The reason of a pause, in plain words, with when it ends. Times are said as `whenText` says them. */
export function pauseText(p: HostPause, now: Date): string {
  const ends = p.until ? whenText(p.until, now) : null;
  if (pausedByTorca(p)) {
    const why = p.reason ?? p.note ?? "paused automatically";
    return `by torca: ${why}${ends ? `, resumes ${ends}` : p.auto_resume ? ", resumes by itself" : ""}`;
  }
  const head = `by ${p.by}${p.since ? `, ${whenText(p.since, now)}` : ""}`;
  const note = p.note ?? p.reason;
  return [head, note, ends ? `ends ${ends}` : null].filter(Boolean).join(" · ");
}

/**
 * One line, only from what the worker reported: why it takes no work, or that it has fewer slots in effect than its
 * maximum. Null while it takes work with all its slots. It never names a cause the data does not name: a lower slot
 * count is said as a count (and as automatic when `slots_mode` says so), not as "memory".
 */
export function hostWhy(h: WhyInput): string | null {
  if (h.stale) {
    const age = h.ageNowS ?? h.reportAgeS;
    return age === null ? "offline: no report time" : `offline: last report ${dur(age)} old`;
  }
  const parts: string[] = [];
  if (h.draining) parts.push(h.slotsUsed > 0 ? `finishing ${h.slotsUsed} ${h.slotsUsed === 1 ? "job" : "jobs"}, then ready for maintenance` : "empty, ready for maintenance");
  else if (!h.accepting) {
    const w = whyNoWork(h);
    if (h.pause) parts.push(pauseText(h.pause, h.now ?? new Date()));
    else parts.push(w?.pause ? `paused: ${w.detail ?? "no detail"}` : `takes no new work: ${w?.text ?? "no reason reported"}${w?.detail ? ` (${w.detail})` : ""}`);
  }
  if (h.load.busy === true) parts.push(`busy: ${h.load.busy_reason ?? "no reason reported"}`);
  const max = slotsMaxOf(h.load, h.settings);
  if (max !== null && h.slotsLimit < max) parts.push(`${h.slotsLimit} of ${max} slots in effect${h.settings?.slots_mode === "auto" ? " (automatic slots)" : ""}`);
  else if (h.slotsLimit > 0 && h.slotsUsed >= h.slotsLimit && !parts.length) parts.push(`all ${h.slotsLimit} slots in use`);
  return parts.length ? clean(parts.join("; "), 300) : null;
}

/**
 * The slots of a worker as one fixed phrase: "3 running · 4 allowed now of 16" (used, in effect now, configured
 * maximum). A number the worker did not report is "—" and keeps its place.
 */
export const slotsLine = (used: number | null | undefined, now: number | null | undefined, max: number | null | undefined) => `${used ?? "—"} running · ${now ?? "—"} allowed now of ${max ?? "—"}`;

/** What "allowed now" means, for a hover text; says "set automatically" only when the worker's slots mode is automatic. */
export const slotsHelp = (mode: string | null | undefined) =>
  mode === "auto"
    ? "Allowed now is set automatically from free memory and load, never above the maximum."
    : "Allowed now is how many runs the worker may take at this moment. With automatic slots it is set from free memory and load, never above the maximum.";
