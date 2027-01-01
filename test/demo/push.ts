/**
 * A made-up Bridge for looking at the screens without torca: sends invented tickets, machines and queues through the real
 * connect API, then keeps them fresh. `node test/demo/push.ts <address> <connection token> [--once]`. Nothing here is real data.
 */
import { createHash } from "node:crypto";

const [address, token, once] = process.argv.slice(2);
if (!token) throw new Error("node test/demo/push.ts <address> <connection token> [--once]");
const start = Date.now();
const at = (min: number) => new Date(start - min * 60_000).toISOString().replace(/\.\d+Z$/, "Z");
const schema = "torca.cloud/1";

const send = async (what: string, body: object) => {
  const r = await fetch(`${address}/connect/v1/${what}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ schema, message: what, clock: at(0), ...body }) });
  if (!r.ok) throw new Error(`${what}: ${r.status} ${await r.text()}`);
};

type Rec = { kind: string; key: string; rev: string; as_of: string; data: object };
const rec = (kind: string, key: string, data: object): Rec => ({ kind, key, rev: createHash("sha256").update(JSON.stringify(data)).digest("hex"), as_of: new Date().toISOString(), data });

const HOSTS = [
  { host: "worker-1", used: 3, limit: 4, cpu: 71, mem: 58, disk: 212 },
  { host: "worker-2", used: 2, limit: 4, cpu: 44, mem: 39, disk: 388 },
  { host: "worker-3", used: 0, limit: 2, cpu: 3, mem: 21, disk: 96 },
];
const QUEUES = [
  { id: "q_7fk2mz", name: "calm-otter", priority: "high", weight: 2 },
  { id: "q_3hd8wq", name: "brisk-heron", priority: "normal", weight: 1 },
  { id: "q_9pl4xs", name: "quiet-maple", priority: "low", weight: 1 },
];
const TITLES = ["Add CSV export to the invoice list", "Fix time zone of the daily summary", "Sign-in form: show the reason of a refusal", "Search by customer number", "Move image resizing to a background job", "Retry failed webhooks with a longer wait",
  "Paging for the orders table", "Remove the old settings page", "Keyboard access for the date picker", "Cache the price list", "Validate addresses before saving", "Report slow database queries", "Show the last sync on every card", "Split the billing module", "Bulk archive for projects",
  "Tests for the discount rules", "Rename the API error codes", "Faster start of the worker", "Email template for refunds", "Limit upload size to 20 MB", "Audit log for role changes", "Print view for quotes", "Fix the broken link in the footer", "Upgrade the test runner"];
const STATES = ["done", "done", "done", "done", "done", "done", "running", "running", "running", "running", "running", "in_review", "in_review", "ready", "ready", "ready", "blocked", "held", "held", "failed", "done", "ready", "done", "done"];
const AREAS = ["web", "api"];

function records(): Rec[] {
  const out: Rec[] = [];
  let slot = 0;
  const ofQueue = (q: number, s: string) => STATES.filter((x, i) => i % 3 === q && x === s).length;
  TITLES.forEach((title, i) => {
    const id = 101 + i;
    const state = STATES[i];
    const project = AREAS[i % 2];
    const ran = !["ready", "held", "blocked"].includes(state);
    const host = ran ? HOSTS[slot++ % 2].host : null;
    const started = state === "running" ? 6 + i : 60 + i * 37;
    const cost = 0.6 + (i % 7) * 0.45;
    const pr = ["done", "in_review"].includes(state) ? `https://example.org/acme/${project}/pull/${300 + i}` : null;
    out.push(rec("ticket", String(id), { id, project, state, priority: i % 5 === 0 ? 80 : 50, after: state === "blocked" ? [id - 3] : [], batch: null, runs: ran ? 1 : 0, attempts: ran ? 1 : 0, cost_usd: state === "running" ? null : ran ? cost : null,
      waiting_reason: state === "blocked" ? `waits for #${id - 3}` : null, author: "cli:maintainer", digest: `sha256:${"0".repeat(32)}`, created_at: at(started + 300), updated_at: at(started), title, branch: ran ? `torca/${id}` : null, pr_url: pr, touches: [],
      source_system: null, source_type: null, source_id: null, source_key: null, source_parent: null, source_url: null, source_rev: null, group: i < 12 ? "Billing" : "Upkeep", release: "2.4", queue: QUEUES[i % 3].id, band: "normal", priority_set_by: null, priority_set_at: null }));
    out.push(rec("ticket_text", String(id), { ticket_id: id, body: `## What\n\n${title}.\n\n## Done when\n\n- The change has a test.\n- The docs say how to use it.`, summary_md: state === "done" ? "Done, with tests." : null, digest: `sha256:${"0".repeat(32)}` }));
    if (!ran) return;
    const ended = state === "running" ? null : at(started - 22);
    out.push(rec("run", `t${id}-r1`, { job_key: `t${id}-r1`, run_id: `demo-${id}`, ticket_id: id, run_number: 1, state: ended ? (state === "failed" ? "failed" : "completed") : "running", phase: ended ? "finished" : "agent_running", host, runner: "claude", model: "claude-sonnet-5-6", route: "default",
      started_at: at(started), ended_at: ended, outcome: ended ? (state === "failed" ? "failed" : "succeeded") : null, cost_usd: ended ? cost : null, cost_estimated: ended ? false : null, verify: null }));
    if (pr) out.push(rec("result", String(id), { ticket_id: id, branch: `torca/${id}`, pr_url: pr, pr_state: state === "done" ? "merged" : "open", checks: "passing", conflict_paths: [], gate_state: state === "done" ? "merged" : "waiting", updated_at: at(started - 22) }));
  });
  for (const h of HOSTS)
    out.push(rec("host", h.host, { host: h.host, version: "1.8.0", report_at: new Date().toISOString(), accepting: true, draining: false, slots_used: h.used, slots_limit: h.limit, slots_max: 6, disk_free_gb: h.disk, disk_total_gb: 500, memory_free_gb: 32 - h.mem * 0.32, memory_total_gb: 32, cpu_pct: h.cpu, mem_pct: h.mem, busy: false, busy_reason: null,
      guards: [{ name: "disk", ok: true, detail: "" }], runners: [{ name: "claude", type: "claude_code", available: true, authenticated: true, auth_failed_at: null, version: "2.1.0" }], capabilities: ["git"],
      settings: { limit: h.limit, slots_mode: "auto", busy_above_pct: 75, resume_below_pct: 60, min_free_disk_gb: 20, min_free_ram_gb: 4, start_step: 1, start_settle_s: 60, capabilities: ["git"], allowed_repos: [], from_file: [] } }));
  QUEUES.forEach((q, i) => out.push(rec("tqueue", q.id, { ...q, share_pct: q.weight * 25, max_running: null, route: null, default: i === 1, paused: false, projects: [], running: ofQueue(i, "running"), ready: ofQueue(i, "ready"), held: ofQueue(i, "held"), changed_at: at(200), changed_by: "cli:maintainer", deleted_at: null, old_names: {} })));
  const line = STATES.flatMap((x, i) => (x === "ready" ? [101 + i] : []));
  out.push(rec("plan", "current", { at: at(1), horizon_s: 14400, lookahead: 2, placed: line.length, cut: false, old: false, tickets: line.map((id, i) => ({ ticket_id: id, project: AREAS[(id - 101) % 2], position: i + 1, likely_host: HOSTS[i % 3].host, wave: 1, eta_s: 300 * (i + 1), starts_at: at(-5 * (i + 1)), code: "full", reason: "every slot is in use" })) }));
  out.push(rec("quota", "claude/five_hour", { runner: "claude", window: "five_hour", used_pct: 46, status: "ok", resets_at: at(-150), observed_at: at(1) }));
  for (let m = 1435; m >= 0; m -= 5) out.push(rec("sample", at(m), { time: at(m), slots_used: 2 + Math.round(2 + 2 * Math.sin(m / 90)), slots_total: 10, waiting: 3 + (m % 4), running: 2 + Math.round(2 + 2 * Math.sin(m / 90)), finished: Math.floor((1440 - m) / 90), cost_usd: Math.round((1440 - m) / 8) / 10 }));
  return out;
}

const epoch = "01JFX3Q5ZK0000000000000000";
const instance_id = "ci_demo01";
const write = ["ticket.approve", "ticket.hold", "ticket.move", "ticket.set_priority", "pause_host", "resume_host", "queue.add", "queue.pause", "queue.resume", "queue.rename", "queue.set"];
await send("hello", { protocols: [schema], torca_version: "1.8.0", installation: "de30", epoch, instance_id, policy: { accept: ["tickets"], share: ["tickets", "logs"], host_actions: true, ticket_actions: true, queue_actions: true, requests: write } });
const push = (records: Rec[], full: boolean, events: object[] = []) => send("sync", { epoch, instance_id, full, prefect: "ok", records, removed: [], events, events_left: 0, results: [] });
const events = Array.from({ length: 24 }, (_, i) => ({ table: "events", id: i + 1, time: at(500 - i * 20), type: i % 2 ? "job.finished" : "job.started", ticket_id: 101 + (i % 11), job_key: `t${101 + (i % 11)}-r1`, actor: "bridge", data: { host: HOSTS[i % 2].host } }));
await push(records(), false, events);
console.log("sent");
while (!once) {
  await new Promise((r) => setTimeout(r, 15_000));
  await push(records().filter((r) => r.kind === "host"), false);
}
