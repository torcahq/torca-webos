/**
 * The plain rules of making and changing a queue, no React: the share in percent, the arguments a form makes, the torca command of each request and what its toast says when
 * the Bridge is done. Node runs this file directly in tests (src/live/queue-rules.test.ts).
 */

export const QUEUE_PRIORITIES = ["high", "normal", "low"] as const;
export type QueuePriority = (typeof QUEUE_PRIORITIES)[number];

/** torca's rule for a queue name, kept for the commands below: a command names a queue by name only when torca allows it. */
const NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const NAME_MAX = 32;

/** The share of `weight` against the weights of the other queues of the same priority, in percent. */
export function sharePct(weight: number, others: number[]): number {
  const w = Number.isFinite(weight) && weight >= 1 ? weight : 0;
  const all = w + others.reduce((a, b) => a + b, 0);
  return all > 0 ? (w / all) * 100 : 0;
}

/** What the form holds: text as typed. `maxRunning` "" = no limit. */
export type QueueForm = { priority: QueuePriority; weight: string; maxRunning: string };
/** A queue as stored (the copy): what an edit starts from. */
export type QueueBase = { id: string; name: string; priority: string; weight: number; maxRunning: number | null; isDefault: boolean; /** read-only here (torca 1.10) */ tags?: string[] };

const whole = (s: string) => (/^\d{1,9}$/.test(s.trim()) ? Number(s.trim()) : NaN);

/** Why the numbers cannot be sent, per field, or an empty object. */
export function formProblems(v: QueueForm): { weight?: string; maxRunning?: string } {
  const out: { weight?: string; maxRunning?: string } = {};
  const w = whole(v.weight);
  if (!(w >= 1)) out.weight = "A whole number, 1 or more.";
  if (v.maxRunning.trim() !== "" && !(whole(v.maxRunning) >= 1)) out.maxRunning = "A whole number, 1 or more; empty for no limit. To start nothing, pause the queue.";
  return out;
}

const maxOf = (s: string): number | null => (s.trim() === "" ? null : whole(s));

/** `queue.add` from the form: no name (null), no repository (a queue is one piece of work and takes tickets of any); torca draws two words and the answer gives them. */
export function addArgs(v: QueueForm) {
  return { name: null, priority: v.priority, weight: whole(v.weight), max_running: maxOf(v.maxRunning), projects: [] as string[] };
}

/**
 * `queue.set` from an edit: only what changed. "Most running" left as it was is left out (it keeps its setting);
 * emptied, it is `null` (no limit). null when nothing changed.
 */
export function setArgs(base: QueueBase, v: QueueForm): Record<string, unknown> | null {
  const out: Record<string, unknown> = { queue: base.id };
  if (v.priority !== base.priority) out.priority = v.priority;
  const w = whole(v.weight);
  if (w !== base.weight) out.weight = w;
  const m = maxOf(v.maxRunning);
  if (m !== base.maxRunning) out.max_running = m;
  return Object.keys(out).length > 1 ? out : null;
}


/* ---------- commands and words ---------- */

/** A queue in a shell command: its name only when torca allows it (so it is safe to paste), else its id. */
const word = (name: string | null | undefined, id?: string) => (name && NAME.test(name) && name.length <= NAME_MAX ? name : id && /^q_[a-z0-9]{1,32}$/.test(id) ? id : null);
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const limitWord = (m: unknown) => (m === null ? "none" : String(m));

/**
 * The torca command that does what a queue request asks; null when there is no safe one (a name that is not
 * torca's). `nameOf`: a queue's present name by id.
 */
export function queueCommand(name: string, args: Record<string, unknown>, nameOf: (id: string) => string | null = () => null): string | null {
  const id = typeof args.queue === "string" ? args.queue : "";
  const q = word(nameOf(id), id);
  switch (name) {
    case "queue.add": {
      const n = args.name === null || args.name === undefined ? "" : word(String(args.name));
      if (n === null) return null;
      const parts = ["torca queue add", n, `--priority ${args.priority}`, `--weight ${args.weight}`, args.max_running === null ? "" : `--max-running ${args.max_running}`].filter(Boolean);
      const projects = Array.isArray(args.projects) ? (args.projects as string[]).filter((p) => PROJECT.test(p)) : [];
      const add = parts.join(" ");
      return projects.length && n ? `${add} && torca queue assign ${n} ${projects.map((p) => `--project ${p}`).join(" ")}` : add;
    }
    case "queue.set": {
      if (!q) return null;
      const opts = [args.priority ? `--priority ${args.priority}` : "", args.weight ? `--weight ${args.weight}` : "", Object.hasOwn(args, "max_running") ? `--max-running ${limitWord(args.max_running)}` : "", args.default ? "--default" : ""].filter(Boolean);
      return `torca queue set ${q} ${opts.join(" ")}`;
    }
    case "queue.rename": {
      const to = word(String(args.name));
      return q && to ? `torca queue rename ${q} ${to}` : null;
    }
    case "queue.delete":
      return q ? `torca queue rm ${q}` : null;
    case "queue.restore":
      return q ? `torca queue restore ${q}` : null;
    case "queue.assign": {
      if (!q) return null;
      const p = Array.isArray(args.projects) ? (args.projects as string[]).filter((x) => PROJECT.test(x)).map((x) => `--project ${x}`) : [];
      const t = Array.isArray(args.ticket_ids) ? (args.ticket_ids as number[]).filter((x) => Number.isSafeInteger(x) && x > 0).map((x) => `--ticket ${x}`) : [];
      return [`torca queue assign ${q}`, ...p, ...t].join(" ");
    }
    case "queue.pause":
      return q ? `torca pause queue:${q}` : null;
    case "queue.resume":
      return q ? `torca resume queue:${q}` : null;
    default:
      return null;
  }
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Array.isArray(v) ? v.length : isRec(v) ? Object.keys(v).length : 0);
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const plural = (k: number, one: string, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** What happened, in one sentence, from the Bridge's result: the toast's line once a queue request is done. */
export function doneLine(name: string, result: Record<string, unknown> | null, nameOf: (id: string) => string | null = () => null): string | null {
  if (!result) return null;
  const qn = (typeof result.name === "string" && result.name) || (typeof result.queue === "string" ? (nameOf(result.queue) ?? result.queue) : "the queue");
  const changed = result.changed !== false;
  switch (name) {
    case "queue.add": {
      const p = n(result.projects);
      return `Queue ${qn} made${p ? ` with ${plural(p, "project")}` : ""}.`;
    }
    case "queue.set": {
      if (!changed) return `Queue ${qn} already had these settings; nothing changed.`;
      const nw = isRec(result.new) ? result.new : {};
      const said: string[] = [];
      if (typeof nw.priority === "string") said.push(`priority ${nw.priority}`);
      if (typeof nw.weight === "number") said.push(`share ${nw.weight}`);
      if (Object.hasOwn(nw, "max_running")) said.push(`most running ${nw.max_running === null ? "no limit" : nw.max_running}`);
      if (nw.default === true || nw.is_default === true) said.push("now the default queue");
      return `Queue ${qn} changed${said.length ? `: ${said.join(", ")}` : ""}.`;
    }
    case "queue.rename":
      if (!changed) return `Queue ${qn} already had this name.`;
      return typeof result.old_name === "string" ? `Queue ${result.old_name} is now called ${qn}.` : `The queue is now called ${qn}.`;
    case "queue.delete": {
      const p = n(result.moved_projects);
      const t = n(result.moved_tickets);
      // since torca 1.10 a queue goes only without unfinished tickets, and its repositories have no queue then
      if (typeof result.moved_to !== "string") return `Queue ${qn} deleted.${p ? (p === 1 ? " 1 repository has no queue of its own now." : ` ${p} repositories have no queue of their own now.`) : ""}`;
      const to = nameOf(result.moved_to) ?? "another queue";
      const moved = p || t ? ` ${[p ? plural(p, "project") : "", t ? plural(t, "waiting ticket") : ""].filter(Boolean).join(" and ")} moved to ${to}.` : "";
      return `Queue ${qn} deleted.${moved}`;
    }
    case "queue.restore": {
      const p = n(result.restored_projects);
      const t = n(result.restored_tickets);
      return `Queue ${qn} restored${p || t ? ` with ${[p ? plural(p, "project") : "", t ? plural(t, "ticket") : ""].filter(Boolean).join(" and ")}` : ""}.`;
    }
    case "queue.assign": {
      const p = n(result.old_projects);
      const t = n(result.old_tickets);
      if (!changed || (!p && !t)) return `Already in queue ${qn}; nothing moved.`;
      return `${[p ? plural(p, "project") : "", t ? plural(t, "ticket") : ""].filter(Boolean).join(" and ")} moved to queue ${qn}.`;
    }
    case "queue.pause":
      return changed ? `Queue ${qn} paused: it starts nothing new; running jobs finish.` : `Queue ${qn} was paused already; its pause is kept.`;
    case "queue.resume":
      return changed ? `Queue ${qn} resumed.` : `Queue ${qn} was not paused.`;
    default:
      return null;
  }
}

/** "What this does": one sentence for the form. */
export function whatThisDoes(v: QueueForm, o: { mode: "new" | "edit"; sharePct: number }): string {
  const limit = v.maxRunning.trim() === "" ? "no limit" : `at most ${v.maxRunning.trim()} running`;
  return o.mode === "new"
    ? `Makes a ${v.priority}-priority queue, named by torca with two words, with ${o.sharePct.toFixed(0)} % of the ${v.priority} queues' slots, ${limit}.`
    : `The queue gets ${v.priority} priority, ${o.sharePct.toFixed(0)} % of the ${v.priority} queues' slots and ${limit}.`;
}
