/**
 * The Activity tab of a queue: one line per change, from the Bridge's event and, when the change was asked from this
 * app, the request's result (torca docs/cloud-protocol.md "Queue requests"). No React, no database: Node runs it in tests.
 */

export type ActivityIn = { kind: string; data: Record<string, unknown>; createdBy: string | null; args: Record<string, unknown> | null; result: Record<string, unknown> | null };
export type ActivityLine = { what: string; /** from what to what; null when neither the event nor a request says */ change: string | null; who: string | null };

const WHAT: Record<string, string> = {
  "cloud.queue_added": "made", "cloud.queue_set": "settings changed", "cloud.queue_renamed": "renamed", "cloud.queue_deleted": "deleted",
  "cloud.queue_restored": "restored", "cloud.queue_assigned": "projects or tickets moved here", "cloud.queue_paused": "paused", "cloud.queue_resumed": "resumed",
};
const LABEL: Record<string, string> = { priority: "priority", weight: "weight", max_running: "most running", default: "default" };

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const show = (v: unknown) => (v === null || v === undefined ? "no limit" : typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : "…");

/** `names`: queue id → name, for "from" queues of a move. */
export function activityLine(e: ActivityIn, names: Record<string, string> = {}): ActivityLine {
  const r = obj(obj(e.result)?.result) ?? {};
  const who = typeof e.data.requested_by === "string" ? e.data.requested_by : e.createdBy;
  const what = WHAT[e.kind] ?? e.kind.replace(/^cloud\.queue_/, "queue ").replace(/_/g, " ");
  let change: string | null = null;
  if (e.kind === "cloud.queue_set") {
    const o = obj(r.old) ?? {};
    const n = obj(r.new) ?? {};
    const keys = [...new Set([...Object.keys(o), ...Object.keys(n)])].sort();
    change = keys.length ? keys.map((k) => `${LABEL[k] ?? k} ${show(o[k])} → ${show(n[k])}`).join(", ") : null;
  } else if (e.kind === "cloud.queue_renamed") {
    const to = typeof e.args?.name === "string" ? e.args.name : typeof r.name === "string" ? r.name : null;
    change = typeof r.old_name === "string" && to ? `${r.old_name} → ${to}` : null;
  } else if (e.kind === "cloud.queue_assigned" || e.kind === "cloud.queue_added") {
    const moved = obj(r.old_projects);
    change = moved && Object.keys(moved).length ? Object.entries(moved).map(([p, q]) => `${p} from ${typeof q === "string" ? (names[q] ?? q) : "—"}`).join(", ") : null;
  } else if (e.kind === "cloud.queue_paused") {
    change = "until " + (typeof r.until === "string" ? r.until : "resumed");
  }
  if (e.data.changed === false) change = change ? `${change} (no change)` : "no change";
  return { what, change, who };
}
