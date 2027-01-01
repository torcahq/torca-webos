/**
 * Signed requests from this app to a Bridge (torca `docs/cloud-protocol.md`, "Requests", "Host actions", "Ticket
 * requests"). A request can start an agent on a person's machine, so every request is checked here, on the server,
 * before it is signed, and nothing is taken from the browser but the wish and what the page showed:
 *
 * 1. the caller: signed in, and in the workspace asked for;
 * 2. the Bridge belongs to the workspace;
 * 3. the name has a rule (RULES) and the caller's role may ask it (members: tickets; admins only: hosts);
 * 4. the Bridge's last `hello.policy.requests` has the name (torca 1.5 or older: `host_actions` = the two host ones);
 * 5. `args` are checked field by field (strict: no extra member, ids whole numbers, hosts by the protocol's pattern),
 *    and every ticket or host named is one of that Bridge's in the copy;
 * 6. what the page showed must still be what is stored: the ticket's `digest` for an approval (the browser sends the
 *    digest it displayed; it must be the stored one of the ticket and of its text, and a Bridge that shares no texts
 *    takes no approval from here: nobody approves what they could not read), its state and `updated_at` for priority and move.
 *    `expect` is built from the stored ticket, never from the browser.
 *
 * Only then is the request built, signed (src/server/signing.ts) and stored in `requests`, state `waiting`, with
 * `not_before` 5 s ahead (the Undo window: an undone request is never sent) and a life of 5 minutes.
 *
 * Logs one line per request: id, name, Bridge, state. Never arguments, ticket text or the key.
 * No Next.js imports: tests run this file directly with Node and give it a stubbed `Who`.
 */
import { randomBytes } from "node:crypto";

import { and, desc, eq, inArray, lt, notInArray, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema.ts";
import type { Who } from "./bridges.ts";
import { canonicalJson, envSigner, type Signer } from "./signing.ts";

const { bridges, hosts, ingestState, records, requests, syncState, tickets, tqueues, workspaces } = schema;
type Db = NodePgDatabase<typeof schema>;

/** How long after asking a request may go out: the Undo window. */
export const UNDO_MS = 5_000;
/** A request's life: after it, it is never sent again. */
export const LIFE_MS = 5 * 60_000;
/** How long after asking a done request can still be undone (this app's clock; the toast names it). */
export const UNDO_DONE_MS = 10 * 60_000;
/**
 * A pause that is set is lifted by Resume only. torca merges a later pause of the same scope into it, and one that
 * ends sooner leaves no trace, so an Undo could lift an operator's pause without anyone seeing it.
 */
export const NO_UNDO_ONCE_DONE: ReadonlySet<string> = new Set(["pause_host", "queue.pause"]);
/** At most this many open (waiting or sent) requests per Bridge, so one page cannot flood a Bridge. */
export const OPEN_MAX = 100;
/** The protocol: a Bridge takes at most 10 requests from one answer. */
export const PER_ANSWER = 10;

export type Role = "member" | "admin";
export type RequestName =
  | "ticket.approve" | "ticket.hold" | "ticket.set_priority" | "ticket.move" | "pause_host" | "resume_host"
  | "queue.add" | "queue.set" | "queue.rename" | "queue.delete" | "queue.restore" | "queue.assign" | "queue.pause" | "queue.resume"
  | "project.set";

/** The names this app sends, who may ask each, and what it touches. A name without a rule is refused. */
export const RULES: Record<RequestName, { role: Role; on: "ticket" | "host" | "queue" | "project" }> = {
  "ticket.approve": { role: "member", on: "ticket" },
  "ticket.hold": { role: "member", on: "ticket" },
  "ticket.set_priority": { role: "member", on: "ticket" },
  "ticket.move": { role: "member", on: "ticket" },
  pause_host: { role: "admin", on: "host" },
  resume_host: { role: "admin", on: "host" },
  // queues: admins only (torca docs/cloud-protocol.md, "Queue requests": the Bridge trusts the service to check it).
  // Moving a ticket to another queue is `queue.assign`, so it is for admins too.
  "queue.add": { role: "admin", on: "queue" },
  "queue.set": { role: "admin", on: "queue" },
  "queue.rename": { role: "admin", on: "queue" },
  "queue.delete": { role: "admin", on: "queue" },
  "queue.restore": { role: "admin", on: "queue" },
  "queue.assign": { role: "admin", on: "queue" },
  "queue.pause": { role: "admin", on: "queue" },
  "queue.resume": { role: "admin", on: "queue" },
  // a project's queue, share and limit: admins only, as queues (torca docs/cloud-protocol.md, "project.set")
  "project.set": { role: "admin", on: "project" },
};
export const QUEUE_NAMES = (Object.keys(RULES) as RequestName[]).filter((n) => RULES[n].on === "queue");
/** The sentence for a queue that changed between reading and asking (here, or the Bridge's code `changed`). */
export const QUEUE_CHANGED = "This queue changed while you were looking at it.";
/** The sentence for a project whose values changed between reading and asking (its `digest`). */
export const PROJECT_CHANGED = "This project changed while you were looking at it.";
const isName = (n: unknown): n is RequestName => typeof n === "string" && Object.hasOwn(RULES, n);

export type Why =
  | "signed-out" | "not-allowed" | "no-workspace" | "not-admin" | "off" | "no-bridge" | "unknown-name" | "not-taken"
  | "bad-args" | "not-found" | "not-shown" | "changed" | "too-many" | "not-yet" | "nothing-to-undo" | "too-late";

const SAY: Record<Why, string> = {
  "signed-out": "Sign in first.",
  "not-allowed": "This account may not do this.",
  "no-workspace": "This is not your workspace.",
  "not-admin": "Only an admin can do this.",
  off: "Sending requests is not switched on for this app.",
  "no-bridge": "That Bridge is not in this workspace.",
  "unknown-name": "This app does not send that request.",
  "not-taken": "The Bridge does not take this request. Switch it on in its torca.toml, [cloud].",
  "bad-args": "The request is not valid.",
  "not-found": "It is not in the copy of this Bridge.",
  "not-shown": "This app has not shown you the text of this ticket, so it cannot approve it. Use the torca command.",
  changed: "This ticket changed while you were looking at it. Look at it again.",
  "too-many": "Too many requests wait for this Bridge. Try again when they are done.",
  "not-yet": "It went to the Bridge already; Undo is possible once the Bridge says it is done.",
  "too-late": "Undo is possible for 10 minutes. Change it back by hand.",
  "nothing-to-undo": "There is nothing to undo: the request did not change anything.",
};

export class RequestRefused extends Error {
  readonly why: Why;
  constructor(why: Why, message = SAY[why]) {
    super(message);
    this.why = why;
    this.name = "RequestRefused";
  }
}

const log = (line: Record<string, unknown>) => console.info(JSON.stringify({ request: true, ...line }));

/* ---------- ids and times ---------- */

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** A ULID: 48 bits of milliseconds, 80 random bits, Crockford base32, upper case. */
export function ulid(now: Date): string {
  let t = now.getTime();
  let time = "";
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD[t % 32] + time;
    t = Math.floor(t / 32);
  }
  // 80 random bits, 5 at a time
  const r = randomBytes(10);
  let rand = "";
  for (let i = 0; i < 16; i++) {
    let v = 0;
    for (let j = 0; j < 5; j++) {
      const bit = i * 5 + j;
      v = (v << 1) | ((r[bit >> 3] >> (7 - (bit & 7))) & 1);
    }
    rand += CROCKFORD[v];
  }
  return time + rand;
}
export const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** RFC 3339 in UTC to the second, as the protocol's examples write it. */
const wire = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/* ---------- arguments, field by field ---------- */

const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const WORDS = ["urgent", "high", "normal", "low"] as const;
const MAX_TICKETS = 50;
/** `created_by`: `cloud:` and 1 to 63 of A-Z a-z 0-9 . _ @ + -, the first a letter or digit (torca's own check). */
export const CREATED_BY = /^cloud:[A-Za-z0-9][A-Za-z0-9._@+-]{0,62}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const onlyKeys = (o: Record<string, unknown>, allowed: string[], needed: string[] = allowed) =>
  Object.keys(o).every((k) => allowed.includes(k)) && needed.every((k) => Object.hasOwn(o, k));
const ticketId = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;

export type Args =
  | { name: "ticket.approve"; args: { tickets: { id: number; digest: string }[] } }
  | { name: "ticket.hold"; args: { ticket_ids: number[] } }
  | { name: "ticket.set_priority"; args: { ticket_id: number; priority: (typeof WORDS)[number] | number } }
  | { name: "ticket.move"; args: { ticket_id: number; to: "top" | "bottom" } | { ticket_id: number; before: number } }
  | { name: "pause_host" | "resume_host"; args: { host: string } }
  | { name: "queue.add"; args: { name: string | null; priority: Priority; weight: number; max_running: number | null; projects: string[] } }
  | { name: "queue.set"; args: { queue: string; priority?: Priority; weight?: number; max_running?: number | null; default?: true } }
  | { name: "queue.rename"; args: { queue: string; name: string } }
  | { name: "queue.delete" | "queue.restore" | "queue.resume"; args: { queue: string } }
  | { name: "queue.assign"; args: { queue: string; projects: string[]; ticket_ids: number[] } }
  | { name: "queue.pause"; args: { queue: string; until: string | null } }
  | { name: "project.set"; args: ProjectSetArgs };

/** `project.set`: a member left out keeps its value; `max_running: null` stores "no limit"; `reset` gives a value back to torca.toml. */
export type ProjectSetArgs = { project: string; queue?: string; weight?: number; max_running?: number | null; reset?: ("weight" | "max_running" | "queue")[] };
const RESETTABLE = ["weight", "max_running", "queue"] as const;

/* queue arguments, as torca's contract (src/torca/contracts/cloud/requests/queues.py) */
export const QUEUE_ID = /^q_[a-z0-9]{1,32}$/;
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PRIORITY = ["high", "normal", "low"] as const;
type Priority = (typeof PRIORITY)[number];
const isPriority = (v: unknown): v is Priority => typeof v === "string" && (PRIORITY as readonly string[]).includes(v);
const int31 = (v: unknown, min: number): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v < 2 ** 31;
/** A new name: 1 to 64 characters without control characters; the Bridge checks the rest with torca's own rules. */
const queueName = (v: unknown): v is string => typeof v === "string" && v.length >= 1 && v.length <= 64 && !/[\u0000-\u001f\u007f]/.test(v);
const projectList = (v: unknown): v is string[] => Array.isArray(v) && v.length <= MAX_TICKETS && v.every((p) => typeof p === "string" && PROJECT.test(p)) && new Set(v).size === v.length;
const AWARE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** The arguments of `name`, rebuilt from `raw` member by member, or null when anything does not fit. */
export function checkArgs(name: RequestName, raw: unknown): Args | null {
  if (!isObj(raw)) return null;
  switch (name) {
    case "ticket.approve": {
      if (!onlyKeys(raw, ["tickets"]) || !Array.isArray(raw.tickets) || raw.tickets.length < 1 || raw.tickets.length > MAX_TICKETS) return null;
      const seen = new Map<number, string>();
      const out: { id: number; digest: string }[] = [];
      for (const t of raw.tickets) {
        if (!isObj(t) || !onlyKeys(t, ["id", "digest"]) || !ticketId(t.id) || typeof t.digest !== "string" || !DIGEST.test(t.digest)) return null;
        if (seen.has(t.id) && seen.get(t.id) !== t.digest) return null;
        seen.set(t.id, t.digest);
        out.push({ id: t.id, digest: t.digest });
      }
      return { name, args: { tickets: out } };
    }
    case "ticket.hold": {
      if (!onlyKeys(raw, ["ticket_ids"]) || !Array.isArray(raw.ticket_ids) || raw.ticket_ids.length < 1 || raw.ticket_ids.length > MAX_TICKETS) return null;
      if (!raw.ticket_ids.every(ticketId)) return null;
      return { name, args: { ticket_ids: [...(raw.ticket_ids as number[])] } };
    }
    case "ticket.set_priority": {
      if (!onlyKeys(raw, ["ticket_id", "priority"]) || !ticketId(raw.ticket_id)) return null;
      const p = raw.priority;
      const ok = (typeof p === "string" && (WORDS as readonly string[]).includes(p)) || (typeof p === "number" && Number.isInteger(p) && p >= 0 && p <= 100);
      return ok ? { name, args: { ticket_id: raw.ticket_id, priority: p as (typeof WORDS)[number] | number } } : null;
    }
    case "ticket.move": {
      if (!ticketId(raw.ticket_id)) return null;
      if (onlyKeys(raw, ["ticket_id", "to"]) && (raw.to === "top" || raw.to === "bottom")) return { name, args: { ticket_id: raw.ticket_id, to: raw.to } };
      if (onlyKeys(raw, ["ticket_id", "before"]) && ticketId(raw.before) && raw.before !== raw.ticket_id) return { name, args: { ticket_id: raw.ticket_id, before: raw.before } };
      return null;
    }
    case "pause_host":
    case "resume_host":
      return onlyKeys(raw, ["host"]) && typeof raw.host === "string" && HOST.test(raw.host) ? { name, args: { host: raw.host } } : null;
    case "queue.add": {
      if (!onlyKeys(raw, ["name", "priority", "weight", "max_running", "projects"])) return null;
      if (!(raw.name === null || queueName(raw.name)) || !isPriority(raw.priority) || !int31(raw.weight, 1) || !(raw.max_running === null || int31(raw.max_running, 0)) || !projectList(raw.projects)) return null;
      return { name, args: { name: raw.name, priority: raw.priority, weight: raw.weight, max_running: raw.max_running, projects: [...raw.projects] } };
    }
    case "queue.set": {
      if (!onlyKeys(raw, ["queue", "priority", "weight", "max_running", "default"], ["queue"]) || typeof raw.queue !== "string" || !QUEUE_ID.test(raw.queue)) return null;
      const out: { queue: string; priority?: Priority; weight?: number; max_running?: number | null; default?: true } = { queue: raw.queue };
      // left out keeps a setting; only max_running may be null (no limit)
      if (Object.hasOwn(raw, "priority")) { if (!isPriority(raw.priority)) return null; out.priority = raw.priority; }
      if (Object.hasOwn(raw, "weight")) { if (!int31(raw.weight, 1)) return null; out.weight = raw.weight; }
      if (Object.hasOwn(raw, "max_running")) { if (!(raw.max_running === null || int31(raw.max_running, 0))) return null; out.max_running = raw.max_running; }
      if (Object.hasOwn(raw, "default")) { if (raw.default !== true) return null; out.default = true; }
      return Object.keys(out).length > 1 ? { name, args: out } : null;
    }
    case "queue.rename":
      return onlyKeys(raw, ["queue", "name"]) && typeof raw.queue === "string" && QUEUE_ID.test(raw.queue) && queueName(raw.name) ? { name, args: { queue: raw.queue, name: raw.name } } : null;
    case "queue.delete":
    case "queue.restore":
    case "queue.resume":
      return onlyKeys(raw, ["queue"]) && typeof raw.queue === "string" && QUEUE_ID.test(raw.queue) ? { name, args: { queue: raw.queue } } : null;
    case "queue.assign": {
      if (!onlyKeys(raw, ["queue", "projects", "ticket_ids"], ["queue"]) || typeof raw.queue !== "string" || !QUEUE_ID.test(raw.queue)) return null;
      const projects = raw.projects ?? [];
      const ids = raw.ticket_ids ?? [];
      if (!projectList(projects) || !Array.isArray(ids) || ids.length > MAX_TICKETS || !ids.every(ticketId) || (!projects.length && !ids.length)) return null;
      return { name, args: { queue: raw.queue, projects: [...projects], ticket_ids: [...new Set(ids as number[])] } };
    }
    case "project.set": {
      // as torca's SetProjectArgs: one or more of queue, weight, max_running, reset; only max_running may be null
      if (!onlyKeys(raw, ["project", "queue", "weight", "max_running", "reset"], ["project"]) || typeof raw.project !== "string" || !PROJECT.test(raw.project)) return null;
      const out: ProjectSetArgs = { project: raw.project };
      if (Object.hasOwn(raw, "queue")) { if (typeof raw.queue !== "string" || !QUEUE_ID.test(raw.queue)) return null; out.queue = raw.queue; }
      if (Object.hasOwn(raw, "weight")) { if (!int31(raw.weight, 1)) return null; out.weight = raw.weight; }
      if (Object.hasOwn(raw, "max_running")) { if (!(raw.max_running === null || int31(raw.max_running, 1))) return null; out.max_running = raw.max_running; }
      if (Object.hasOwn(raw, "reset")) {
        const r = raw.reset;
        if (!Array.isArray(r) || r.length > 3 || new Set(r).size !== r.length || !r.every((x) => (RESETTABLE as readonly unknown[]).includes(x))) return null;
        if (r.some((x) => Object.hasOwn(out, x))) return null; // set and reset at once
        if (r.length) out.reset = [...r] as ProjectSetArgs["reset"];
      }
      return Object.keys(out).length > 1 ? { name, args: out } : null;
    }
    case "queue.pause": {
      if (!onlyKeys(raw, ["queue", "until"]) || typeof raw.queue !== "string" || !QUEUE_ID.test(raw.queue)) return null;
      if (raw.until !== null && !(typeof raw.until === "string" && AWARE.test(raw.until) && !Number.isNaN(Date.parse(raw.until)))) return null;
      return { name, args: { queue: raw.queue, until: raw.until } };
    }
  }
}

/** The ticket ids a request names (all of them, `before` included). */
function ticketsOf(a: Args): number[] {
  switch (a.name) {
    case "ticket.approve":
      return a.args.tickets.map((t) => t.id);
    case "ticket.hold":
      return a.args.ticket_ids;
    case "ticket.set_priority":
      return [a.args.ticket_id];
    case "ticket.move":
      return "before" in a.args ? [a.args.ticket_id, a.args.before] : [a.args.ticket_id];
    case "queue.assign":
      return a.args.ticket_ids;
    default:
      return [];
  }
}

/* ---------- who, which Bridge, what it takes ---------- */

export const roleOf = (w: Who): Role => (w.role === "admin" ? "admin" : "member");
const mayAsk = (role: Role, name: RequestName) => RULES[name].role === "member" || role === "admin";

/** The workspace of the caller, checked again here. */
export async function checkWho(d: Db, w: Who, workspaceId: string) {
  if (!w.userId) throw new RequestRefused("signed-out");
  const [ws] = await d.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  if (!ws || w.workspaceId !== workspaceId) throw new RequestRefused("no-workspace");
  const createdBy = `cloud:${w.userId}`;
  if (!CREATED_BY.test(createdBy)) throw new RequestRefused("not-allowed", "This account's id cannot be named in a request.");
  return { createdBy, role: roleOf(w) };
}

/** What a Bridge's last hello says it runs. torca 1.5 and older send no `requests`: `host_actions` is the two host ones. */
export function takenNames(st: { requests: string[] | null; hostActions: boolean | null } | undefined): string[] {
  if (!st) return [];
  if (Array.isArray(st.requests)) return st.requests;
  return st.hostActions ? ["pause_host", "resume_host"] : [];
}

/** null share = the Bridge did not say, read as shared (src/db/ticket-text.ts) */
export const sharesText = (b: { share: string[] | null }) => !Array.isArray(b.share) || b.share.includes("tickets");

export async function bridgeOf(d: Db, workspaceId: string, bridgeId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(bridgeId)) throw new RequestRefused("no-bridge");
  const [b] = await d
    .select({ id: bridges.id, name: bridges.name, connected: bridges.connected, lastSeenAt: bridges.lastSeenAt, epoch: ingestState.epoch, requests: ingestState.requests, hostActions: ingestState.hostActions, share: ingestState.share })
    .from(bridges)
    .leftJoin(ingestState, and(eq(ingestState.bridgeId, bridges.id), eq(ingestState.orgId, bridges.orgId)))
    .where(and(eq(bridges.id, bridgeId), eq(bridges.orgId, workspaceId)))
    .limit(1);
  if (!b) throw new RequestRefused("no-bridge");
  return b;
}

export type Options = {
  /** a signing key is set: requests can be sent at all */
  on: boolean;
  bridge_id: string;
  role: Role;
  /** names the Bridge takes now (its last hello) */
  takes: string[];
  /** names this caller may ask of this Bridge now: the rules, the role and what the Bridge takes */
  may: string[];
  connected: boolean;
  last_seen_at: string | null;
  /** the Bridge shares ticket text (null share = it did not say, read as shared) */
  text_shared: boolean;
  /** the Bridge's name when the workspace has several: buttons say which one they act on; null = the only one */
  bridge_name: string | null;
};

/** What the buttons of one Bridge may offer this caller. Never throws for a missing key: `on` is false then. */
export async function requestOptions(d: Db, w: Who, workspaceId: string, bridgeId: string, env: Record<string, string | undefined> = process.env): Promise<Options> {
  const { role } = await checkWho(d, w, workspaceId);
  const b = await bridgeOf(d, workspaceId, bridgeId);
  let on = false;
  try {
    on = envSigner(env) !== null;
  } catch {
    on = false;
  }
  const takes = takenNames(b);
  const [many] = await d.select({ n: sql<number>`count(*)::int` }).from(bridges).where(eq(bridges.orgId, workspaceId));
  return {
    on,
    bridge_id: b.id,
    role,
    takes,
    may: on ? (Object.keys(RULES) as RequestName[]).filter((n) => takes.includes(n) && mayAsk(role, n) && (n !== "ticket.approve" || sharesText(b))) : [],
    connected: b.connected,
    last_seen_at: b.lastSeenAt?.toISOString() ?? null,
    text_shared: sharesText(b),
    bridge_name: many.n > 1 ? b.name : null,
  };
}

/* ---------- asking ---------- */

/** What the page showed: the digest of each ticket's text it displayed, and the state and `updated_at` it showed. */
export type Shown = { state?: string | null; changed_at?: string | null; digest?: string | null };

export type AskIn = { bridgeId: string; name: unknown; args: unknown; shown?: unknown };

/**
 * Checks, builds, signs and stores one request. Throws RequestRefused for any check that fails: then nothing is
 * signed and nothing stored. `signer` defaults to REQUEST_SIGNING_KEY.
 */
export async function askRequest(d: Db, w: Who, workspaceId: string, input: AskIn, now: Date, opts: { signer?: Signer | null; undoes?: string; expectOverride?: Record<string, unknown>; /** its place among the steps of one Undo: they share their times and go out in this order */ seq?: number } = {}) {
  const { createdBy, role } = await checkWho(d, w, workspaceId);
  if (!isName(input.name)) throw new RequestRefused("unknown-name");
  const name = input.name;
  if (!mayAsk(role, name)) throw new RequestRefused("not-admin");
  let signer: Signer | null;
  try {
    signer = opts.signer === undefined ? envSigner() : opts.signer;
  } catch {
    signer = null;
  }
  if (!signer) throw new RequestRefused("off");
  const b = await bridgeOf(d, workspaceId, input.bridgeId);
  if (!b.epoch || !takenNames(b).includes(name)) throw new RequestRefused("not-taken");
  const a = checkArgs(name, input.args);
  if (!a) throw new RequestRefused("bad-args");
  const shown: Shown = isObj(input.shown) ? (input.shown as Shown) : {};

  let expect: Record<string, unknown> = { state: null, changed_at: null, digest: null };
  if (RULES[name].on === "project") {
    expect = await projectExpect(d, workspaceId, b.id, a as Extract<Args, { name: "project.set" }>, shown, opts.expectOverride);
  } else if (RULES[name].on === "queue") {
    expect = await queueExpect(d, workspaceId, b.id, w.userId!, a, shown, now, opts.expectOverride);
  } else if (RULES[name].on === "host") {
    const host = (a.args as { host: string }).host;
    const [h] = await d.select({ name: hosts.name }).from(hosts).where(and(eq(hosts.orgId, workspaceId), eq(hosts.bridgeId, b.id), eq(hosts.name, host))).limit(1);
    if (!h) throw new RequestRefused("not-found", "That worker is not one of this Bridge's.");
  } else {
    const ids = [...new Set(ticketsOf(a))];
    const rows = await d
      .select({ id: tickets.id, state: tickets.state, updatedAt: tickets.updatedAt, digest: sql<string | null>`${records.data}->>'digest'`, updatedRaw: sql<string | null>`${records.data}->>'updated_at'` })
      .from(tickets)
      .leftJoin(records, and(eq(records.bridgeId, tickets.bridgeId), eq(records.orgId, tickets.orgId), eq(records.kind, "ticket"), eq(records.key, sql`${tickets.id}::text`)))
      .where(and(eq(tickets.orgId, workspaceId), eq(tickets.bridgeId, b.id), inArray(tickets.id, ids)));
    if (rows.length !== ids.length) throw new RequestRefused("not-found", "That ticket is not one of this Bridge's.");
    const byId = new Map(rows.map((r) => [r.id, r]));
    if (a.name === "ticket.approve") {
      // the digest the page showed must be the stored one: nobody approves a text they did not see
      if (!sharesText(b)) throw new RequestRefused("not-shown");
      const texts = await d
        .select({ key: records.key, digest: sql<string | null>`${records.data}->>'digest'` })
        .from(records)
        .where(and(eq(records.orgId, workspaceId), eq(records.bridgeId, b.id), eq(records.kind, "ticket_text"), inArray(records.key, ids.map(String))));
      const textOf = new Map(texts.map((x) => [Number(x.key), x.digest]));
      for (const t of a.args.tickets) {
        const stored = byId.get(t.id)!.digest;
        if (!stored || stored !== t.digest) throw new RequestRefused("changed");
        if (!textOf.has(t.id)) throw new RequestRefused("not-shown");
        if (textOf.get(t.id) !== t.digest) throw new RequestRefused("changed"); // the text's record is older or newer
      }
    }
    if (a.name === "ticket.set_priority" || a.name === "ticket.move") {
      const t = byId.get(a.args.ticket_id)!;
      if (opts.expectOverride) {
        expect = { ...expect, ...opts.expectOverride };
      } else {
        if (typeof shown.state !== "string" || typeof shown.changed_at !== "string") throw new RequestRefused("bad-args");
        if (shown.state !== t.state || Date.parse(shown.changed_at) !== t.updatedAt.getTime()) throw new RequestRefused("changed");
        // the Bridge's own text of `updated_at` (it may carry microseconds a JS date would lose)
        expect = { state: t.state, changed_at: t.updatedRaw ?? t.updatedAt.toISOString(), digest: null };
      }
    }
  }

  const id = ulid(new Date(now.getTime() + (opts.seq ?? 0)));
  const created = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const notBefore = new Date(Math.ceil((now.getTime() + UNDO_MS) / 1000) * 1000); // never less than the 5 s the page names
  const expires = new Date(created.getTime() + LIFE_MS);
  const body: Record<string, unknown> = {
    id,
    name,
    scope: "tickets",
    bridge_id: b.id,
    epoch: b.epoch,
    args: a.args,
    expect,
    created_by: createdBy,
    created_at: wire(created),
    not_before: wire(notBefore),
    expires_at: wire(expires),
    key_id: signer.keyId,
  };
  const signed = canonicalJson({ ...body, signature: signer.sign(body) });
  await d.transaction(async (tx) => {
    // bound the open requests of one Bridge; counted and added one at a time per Bridge
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`requests:${b.id}`}, 0))`);
    const [open] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(requests)
      .where(and(eq(requests.orgId, workspaceId), eq(requests.bridgeId, b.id), inArray(requests.state, ["waiting", "sent"])));
    if (open.n >= OPEN_MAX) throw new RequestRefused("too-many");
    await tx.insert(requests).values({
    orgId: workspaceId,
    bridgeId: b.id,
    id,
    name,
    args: a.args as Record<string, unknown>,
    expect,
    askedBy: w.userId!,
    createdAt: created,
    notBefore,
    expiresAt: expires,
    signed,
    state: "waiting",
    undoes: opts.undoes ?? null,
    });
  });
  log({ id, name, bridge: b.id, state: "waiting" });
  return { id, name, state: "waiting" as const, not_before: notBefore.toISOString(), expires_at: expires.toISOString() };
}

/**
 * The `expect` of a queue request: the queue (by id, on this Bridge) must be in the copy, live (deleted for a
 * restore), and still as the page showed it (`shown.changed_at`, null for a queue never changed). `expect.changed_at`
 * is the Bridge's own text of the stored time. An Undo passes `override` (from the Bridge's result) instead.
 * Tickets named by `queue.assign` must be this Bridge's.
 */
async function queueExpect(d: Db, workspaceId: string, bridgeId: string, userId: string, a: Args, shown: Shown, at: Date, override?: Record<string, unknown>) {
  const none = { state: null, changed_at: null, digest: null };
  if (a.name === "queue.add") return none;
  const id = (a.args as { queue: string }).queue;
  const [q] = await d
    .select({ id: tqueues.id, deletedAt: tqueues.deletedAt, changedAt: tqueues.changedAt, raw: sql<string | null>`${records.data}->>'changed_at'` })
    .from(tqueues)
    .leftJoin(records, and(eq(records.bridgeId, tqueues.bridgeId), eq(records.orgId, tqueues.orgId), eq(records.kind, "tqueue"), eq(records.key, tqueues.id)))
    .where(and(eq(tqueues.orgId, workspaceId), eq(tqueues.bridgeId, bridgeId), eq(tqueues.id, id)))
    .limit(1);
  if (!q) throw override ? new RequestRefused("not-yet", "The Bridge has not sent this queue yet. Try Undo again in a moment.") : new RequestRefused("not-found", "That queue is not one of this Bridge's.");
  if (a.name === "queue.restore" ? !q.deletedAt : q.deletedAt) throw new RequestRefused("changed", a.name === "queue.restore" ? "That queue is not deleted." : "That queue is deleted. Restore it first.");
  if (a.name === "queue.assign" && a.args.ticket_ids.length) {
    const rows = await d.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.orgId, workspaceId), eq(tickets.bridgeId, bridgeId), inArray(tickets.id, a.args.ticket_ids)));
    if (rows.length !== a.args.ticket_ids.length) throw new RequestRefused("not-found", "That ticket is not one of this Bridge's.");
  }
  if (override) return { ...none, ...override };
  if (!Object.hasOwn(shown, "changed_at") || !(shown.changed_at === null || typeof shown.changed_at === "string")) throw new RequestRefused("bad-args");
  const was = shown.changed_at === null ? null : Date.parse(shown.changed_at);
  const now = q.changedAt?.getTime() ?? null;
  if (was !== now) {
    // The copy can lag the caller's own change: a time newer than the copy's that the Bridge itself answered to this
    // caller's done request on this queue (the last 10 minutes) is the queue as the caller knows it, so it counts.
    const mine = shown.changed_at !== null && (now === null || (was ?? 0) > now)
      ? await d
          .select({ id: requests.id })
          .from(requests)
          .where(and(eq(requests.orgId, workspaceId), eq(requests.bridgeId, bridgeId), eq(requests.askedBy, userId), eq(requests.state, "done"), sql`${requests.result}->'result'->>'queue' = ${id}`, sql`${requests.result}->'result'->>'changed_at' = ${shown.changed_at}`, sql`${requests.finishedAt} > ${new Date(at.getTime() - 10 * 60_000)}`))
          .limit(1)
      : [];
    if (!mine.length) throw new RequestRefused("changed", QUEUE_CHANGED);
    return { ...none, changed_at: shown.changed_at };
  }
  return { ...none, changed_at: q.changedAt ? (q.raw ?? q.changedAt.toISOString()) : null };
}

/**
 * The `expect` of `project.set`: the project (record `project` of this Bridge) must be in the copy, and its `digest`
 * must be the one the page showed (`shown.digest`); the Bridge compares it again inside its transaction. A queue named
 * must be a live queue of this Bridge. An Undo passes `override` (the result's digest) instead.
 */
async function projectExpect(d: Db, workspaceId: string, bridgeId: string, a: Extract<Args, { name: "project.set" }>, shown: Shown, override?: Record<string, unknown>) {
  const none = { state: null, changed_at: null, digest: null };
  const [p] = await d
    .select({ digest: sql<string | null>`${records.data}->>'digest'` })
    .from(records)
    .where(and(eq(records.orgId, workspaceId), eq(records.bridgeId, bridgeId), eq(records.kind, "project"), eq(records.key, a.args.project)))
    .limit(1);
  if (!p) throw new RequestRefused("not-found", "That project is not one of this Bridge's.");
  if (a.args.queue) {
    const [q] = await d.select({ id: tqueues.id }).from(tqueues).where(and(eq(tqueues.orgId, workspaceId), eq(tqueues.bridgeId, bridgeId), eq(tqueues.id, a.args.queue), sql`${tqueues.deletedAt} is null`)).limit(1);
    if (!q) throw new RequestRefused("not-found", "That queue is not one of this Bridge's.");
  }
  if (override) return { ...none, ...override };
  if (!Object.hasOwn(shown, "digest") || !(shown.digest === null || typeof shown.digest === "string")) throw new RequestRefused("bad-args");
  if ((shown.digest ?? null) !== (p.digest ?? null)) throw new RequestRefused("changed", PROJECT_CHANGED);
  return { ...none, digest: p.digest ?? null };
}

/* ---------- reading ---------- */

export type RequestView = {
  id: string;
  name: string;
  bridge_id: string;
  state: (typeof schema.REQUEST_STATES)[number];
  created_at: string;
  not_before: string | null;
  expires_at: string;
  finished_at: string | null;
  /** the refusal's code and reason (Bridge text, cut at 300 characters), when refused or failed */
  code: string | null;
  reason: string | null;
  /** the Bridge's result (small, ids and numbers) */
  result: Record<string, unknown> | null;
  undoes: string | null;
};

const cut = (v: unknown, n = 300) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, n) : null);

function view(r: schema.RequestRow): RequestView {
  const res = (r.result ?? null) as { result?: Record<string, unknown>; refusal?: { code?: unknown; reason?: unknown } | null } | null;
  return {
    id: r.id,
    name: r.name,
    bridge_id: r.bridgeId,
    state: r.state as RequestView["state"],
    created_at: r.createdAt.toISOString(),
    not_before: r.notBefore?.toISOString() ?? null,
    expires_at: r.expiresAt.toISOString(),
    finished_at: r.finishedAt?.toISOString() ?? null,
    code: cut(res?.refusal?.code, 40),
    reason: cut(res?.refusal?.reason),
    result: isObj(res?.result) ? res.result : null,
    undoes: r.undoes,
  };
}

/** The requests of these ids, in this workspace only (at most 20 ids). Never the signed text. */
export async function requestViews(d: Db, w: Who, workspaceId: string, ids: string[]): Promise<RequestView[]> {
  await checkWho(d, w, workspaceId);
  const ok = [...new Set(ids.filter((i) => ULID.test(i)))].slice(0, 20);
  if (!ok.length) return [];
  const rows = await d.select().from(requests).where(and(eq(requests.orgId, workspaceId), inArray(requests.id, ok)));
  return rows.map(view);
}

/** The latest requests of the workspace (optionally one Bridge), newest first, paged by (created, id). */
export async function requestPage(d: Db, w: Who, workspaceId: string, q: { bridgeId?: string; before?: { at: Date; id: string }; limit?: number } = {}) {
  await checkWho(d, w, workspaceId);
  const limit = Math.min(Math.max(q.limit ?? 25, 1), 100);
  const rows = await d
    .select()
    .from(requests)
    .where(
      and(
        eq(requests.orgId, workspaceId),
        q.bridgeId ? eq(requests.bridgeId, q.bridgeId) : undefined,
        q.before ? or(lt(requests.createdAt, q.before.at), and(eq(requests.createdAt, q.before.at), lt(requests.id, q.before.id))) : undefined,
      ),
    )
    .orderBy(desc(requests.createdAt), desc(requests.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map(view);
  const last = rows.length > limit ? page[page.length - 1] : null;
  return { rows: page, next: last ? { at: new Date(last.created_at), id: last.id } : null };
}

/* ---------- undo ---------- */

/** The request that undoes a done one, built from its result. Empty: it changed nothing. */
export type Step = { name: RequestName; args: Record<string, unknown>; /** an Undo's own `expect`, from the result */ expect?: Record<string, unknown> };

/** `{project or ticket id → queue id}` grouped as one `queue.assign` per queue (at most 50 of each, as the contract). */
function assignBack(projects: unknown, tickets_: unknown): Step[] {
  const by = new Map<string, { projects: string[]; ticket_ids: number[] }>();
  const add = (q: unknown, f: (g: { projects: string[]; ticket_ids: number[] }) => void) => {
    if (typeof q !== "string" || !QUEUE_ID.test(q)) return;
    const g = by.get(q) ?? { projects: [], ticket_ids: [] };
    f(g);
    by.set(q, g);
  };
  if (isObj(projects)) for (const [p, q] of Object.entries(projects)) if (PROJECT.test(p)) add(q, (g) => g.projects.push(p));
  if (isObj(tickets_)) for (const [t, q] of Object.entries(tickets_)) if (/^[1-9]\d*$/.test(t) && ticketId(Number(t))) add(q, (g) => g.ticket_ids.push(Number(t)));
  const out: Step[] = [];
  for (const [queue, g] of by)
    for (let i = 0; i < Math.max(g.projects.length, g.ticket_ids.length); i += MAX_TICKETS) {
      const args: Record<string, unknown> = { queue };
      const p = g.projects.slice(i, i + MAX_TICKETS);
      const t = g.ticket_ids.slice(i, i + MAX_TICKETS);
      if (p.length) args.projects = p;
      if (t.length) args.ticket_ids = t;
      out.push({ name: "queue.assign", args });
    }
  return out;
}

export function reverseOf(r: { name: string; args: Record<string, unknown>; result: Record<string, unknown> | null; createdAt: Date; /** the present priority of the ticket it stood before */ neighbourPriority?: number | null; /** the time of the Undo */ now: Date }): Step[] {
  const res = r.result ?? {};
  const ids = (v: unknown) => (Array.isArray(v) ? v.filter(ticketId) : []);
  switch (r.name) {
    case "project.set": {
      // the stored values before, and the ones that had none go back to the file; never over someone else's change
      const old = isObj(res.old) ? res.old : {};
      const unset = Array.isArray(res.old_unset) ? res.old_unset.filter((x): x is (typeof RESETTABLE)[number] => (RESETTABLE as readonly unknown[]).includes(x)) : [];
      const args: Record<string, unknown> = { project: r.args.project };
      for (const k of RESETTABLE) if (Object.hasOwn(old, k) && !unset.includes(k)) args[k] = old[k];
      if (unset.length) args.reset = unset;
      if (res.changed !== true || Object.keys(args).length < 2 || typeof res.digest !== "string") return [];
      return [{ name: "project.set", args, expect: { digest: res.digest } }];
    }
    case "ticket.approve": {
      const t = ids(res.approved);
      return t.length ? [{ name: "ticket.hold", args: { ticket_ids: t } }] : [];
    }
    case "ticket.hold": {
      const t = ids(res.held);
      // the digests are added from what the page shows now (see undoRequest)
      return t.length ? [{ name: "ticket.approve", args: { tickets: t.map((id) => ({ id, digest: "" })) } }] : [];
    }
    case "ticket.set_priority":
    case "ticket.move": {
      // one request, so that one `expect` guards all of it. A ticket moved before another takes its priority (torca's
      // `ticket move`), so where the old neighbour still has the old priority that brings back both; a move never
      // makes a ticket urgent, so an urgent one gets its priority back and its place is lost.
      if (res.changed !== true || !ticketId(res.ticket_id)) return [];
      const id = res.ticket_id;
      const old = res.old_priority;
      if (typeof old !== "number" || !Number.isInteger(old) || old < 0 || old > 100) return [];
      const urgentLost = res.old_band === "urgent" && res.band !== "urgent";
      if (ticketId(res.old_before) && r.neighbourPriority === old && !urgentLost) return [{ name: "ticket.move", args: { ticket_id: id, before: res.old_before } }];
      if (old !== res.priority) return [{ name: "ticket.set_priority", args: { ticket_id: id, priority: old } }];
      return [{ name: "ticket.move", args: { ticket_id: id, to: "bottom" } }];
    }
    case "pause_host":
    case "queue.pause":
      return []; // see NO_UNDO_ONCE_DONE
    case "resume_host":
      return res.lifted === true && typeof res.host === "string" ? [{ name: "pause_host", args: { host: res.host } }] : [];
  }
  // queues (torca docs/cloud-protocol.md, "Queue requests", the table of results): each Undo is built from the result
  const q = typeof res.queue === "string" && QUEUE_ID.test(res.queue) ? res.queue : null;
  if (!q || res.changed !== true) return [];
  // the change must still be the latest one of that queue: the Bridge refuses it (code `changed`) otherwise
  const guard = typeof res.changed_at === "string" ? { expect: { changed_at: res.changed_at } } : {};
  switch (r.name) {
    case "queue.add":
      // assigning does not touch the queue's time, so the guard still holds after the steps before it
      return [...assignBack(res.old_projects, null), { name: "queue.delete", args: { queue: q }, ...guard }];
    case "queue.set": {
      const old = isObj(res.old) ? res.old : {};
      const back: Record<string, unknown> = {};
      if (isPriority(old.priority)) back.priority = old.priority;
      if (int31(old.weight, 1)) back.weight = old.weight;
      if (Object.hasOwn(old, "max_running") && (old.max_running === null || int31(old.max_running, 0))) back.max_running = old.max_running;
      const out: Step[] = Object.keys(back).length ? [{ name: "queue.set", args: { queue: q, ...back }, ...guard }] : [];
      const was = res.default_was ?? old.default_was;
      if (typeof was === "string" && QUEUE_ID.test(was) && was !== q) out.push({ name: "queue.set", args: { queue: was, default: true } });
      return out;
    }
    case "queue.rename":
      return queueName(res.old_name) ? [{ name: "queue.rename", args: { queue: q, name: res.old_name }, ...guard }] : [];
    case "queue.delete":
      return [{ name: "queue.restore", args: { queue: q }, ...guard }];
    case "queue.restore":
      return [{ name: "queue.delete", args: { queue: q }, ...guard }];
    case "queue.assign":
      return assignBack(res.old_projects, res.old_tickets);
    case "queue.resume": {
      if (res.until === null || res.until === undefined) return [{ name: "queue.pause", args: { queue: q, until: null } }];
      // a pause that would have run out by now is over either way: never one without an end in its place
      return typeof res.until === "string" && AWARE.test(res.until) && Date.parse(res.until) > r.now.getTime() ? [{ name: "queue.pause", args: { queue: q, until: res.until } }] : [];
    }
    default:
      return [];
  }
}

/** The Bridge's answer is about what was asked: an Undo never reaches a host, queue or ticket the request did not name. */
function answersIt(row: schema.RequestRow, res: Record<string, unknown>): boolean {
  const a = row.args as { host?: unknown; queue?: unknown; project?: unknown; ticket_id?: unknown; ticket_ids?: unknown; tickets?: unknown };
  const within = (got: unknown, asked: unknown[]) => !Array.isArray(got) || got.every((x) => asked.includes(x));
  if (row.name === "pause_host" || row.name === "resume_host") return res.host === a.host;
  if (row.name === "ticket.set_priority" || row.name === "ticket.move") return res.ticket_id === a.ticket_id;
  if (row.name === "ticket.approve") return within(res.approved, Array.isArray(a.tickets) ? a.tickets.map((t) => (t as { id?: unknown }).id) : []);
  if (row.name === "ticket.hold") return within(res.held, Array.isArray(a.ticket_ids) ? a.ticket_ids : []);
  if (row.name === "project.set") return res.project === a.project;
  return row.name === "queue.add" || res.queue === a.queue;
}

/** Undo of a resume pauses again: only while nobody else has paused it since. */
async function stillResumed(d: Db, workspaceId: string, row: schema.RequestRow, scope: string, differs: () => RequestRefused) {
  const [s] = await d.select({ pauses: syncState.pauses }).from(syncState).where(and(eq(syncState.orgId, workspaceId), eq(syncState.bridgeId, row.bridgeId))).limit(1);
  if (s?.pauses.some((x) => x.scope === scope)) throw differs();
}

/** Refused as "not yet" just after the request was done (the copy may only be behind), as "changed" later. */
const copyDiffers = (row: schema.RequestRow, now: Date, changed: string) => () =>
  row.finishedAt && now.getTime() - row.finishedAt.getTime() < 60_000
    ? new RequestRefused("not-yet", "The copy does not show this change yet, or it was changed again. Try Undo again in a moment.")
    : new RequestRefused("changed", changed);

/**
 * An Undo takes back this request's change and nobody else's. The Bridge checks that itself where the queue's time
 * moves (`expect.changed_at`); pausing and assigning do not move it, so here the copy must still show what the request
 * left behind. (Between the copy and the Bridge a few seconds stay unguarded: the Bridge has nothing to compare.)
 */
async function queueUnchanged(d: Db, workspaceId: string, row: schema.RequestRow, res: Record<string, unknown>, now: Date) {
  const [q] = await d.select().from(tqueues).where(and(eq(tqueues.orgId, workspaceId), eq(tqueues.bridgeId, row.bridgeId), eq(tqueues.id, String(res.queue)))).limit(1);
  const differs = copyDiffers(row, now, "The queue was changed again since, so there is no Undo. Look at it again.");
  if (!q) throw differs();
  const sameTime = () => (q.changedAt?.getTime() ?? null) === (typeof res.changed_at === "string" ? Date.parse(res.changed_at) : null);
  const keys = (v: unknown) => (isObj(v) ? Object.keys(v) : []);
  switch (row.name) {
    case "queue.resume":
      if (q.paused) throw differs();
      return stillResumed(d, workspaceId, row, `queue:${q.id}`, differs);
    case "queue.assign": {
      if (keys(res.old_projects).some((p) => !q.projects.includes(p))) throw differs();
      const ids = keys(res.old_tickets).map(Number).filter(ticketId);
      if (!ids.length) return;
      const there = await d.select({ id: tickets.id }).from(tickets).where(and(eq(tickets.orgId, workspaceId), eq(tickets.bridgeId, row.bridgeId), inArray(tickets.id, ids), eq(tickets.queue, q.id)));
      if (there.length !== ids.length) throw differs();
      return;
    }
    case "queue.add": {
      const made = Array.isArray(res.projects) ? res.projects : [];
      if (!sameTime() || made.length !== q.projects.length || made.some((p) => !q.projects.includes(p))) throw differs();
      return;
    }
    case "queue.set":
      // making the old default the default again is a second request, on another queue: this one must still be it
      if (typeof (res.default_was ?? (isObj(res.old) ? res.old.default_was : null)) === "string" && (!q.isDefault || !sameTime())) throw differs();
  }
}

/**
 * Undo a request of this caller. Still `waiting` (inside its 5 s): it becomes `undone` and is never sent. Done: the
 * reverse is asked as a new request (checked like any other). `shownDigests`: for undoing a hold, the digest of
 * each ticket's text the page shows now (an Undo of a hold is a new approval).
 */
export async function undoRequest(d: Db, w: Who, workspaceId: string, id: string, now: Date, opts: { signer?: Signer | null; shownDigests?: Record<string, unknown> } = {}) {
  await checkWho(d, w, workspaceId);
  if (!ULID.test(id)) throw new RequestRefused("not-found", "No such request.");
  const [row] = await d.select().from(requests).where(and(eq(requests.orgId, workspaceId), eq(requests.id, id), eq(requests.askedBy, w.userId!))).limit(1);
  if (!row) throw new RequestRefused("not-found", "No such request of yours.");
  if (row.state === "waiting") {
    if (row.undoes) {
      // one step of an Undo: all its steps or none, so nothing is left half taken back
      const steps = await d.transaction(async (tx) => {
        const mine = and(eq(requests.orgId, workspaceId), eq(requests.askedBy, w.userId!), eq(requests.undoes, row.undoes!), inArray(requests.state, ["waiting", "sent"]));
        const open = await tx.select({ id: requests.id, state: requests.state }).from(requests).where(mine).orderBy(requests.createdAt, requests.id).for("update");
        if (!open.some((x) => x.id === id) || open.some((x) => x.state !== "waiting")) throw new RequestRefused("not-yet");
        await tx.update(requests).set({ state: "undone" }).where(and(eq(requests.orgId, workspaceId), inArray(requests.id, open.map((x) => x.id)), eq(requests.state, "waiting")));
        return open;
      });
      for (const s of steps) log({ id: s.id, bridge: row.bridgeId, state: "undone" });
      return { undone: true as const, requests: [] as string[] };
    }
    // one statement: either this or ingest's "sent" wins the row, never both
    const [u] = await d.update(requests).set({ state: "undone" }).where(and(eq(requests.id, id), eq(requests.orgId, workspaceId), eq(requests.state, "waiting"))).returning({ id: requests.id });
    if (u) {
      log({ id, name: row.name, bridge: row.bridgeId, state: "undone" });
      return { undone: true as const, requests: [] as string[] };
    }
    throw new RequestRefused("not-yet");
  }
  if (row.state === "sent") throw new RequestRefused("not-yet");
  if (row.state !== "done") throw new RequestRefused("nothing-to-undo");
  if (NO_UNDO_ONCE_DONE.has(row.name)) throw new RequestRefused("nothing-to-undo", "A pause that is set has no Undo. Resume lifts it, with every other pause of the same worker or queue.");
  if (now.getTime() > row.createdAt.getTime() + UNDO_DONE_MS) throw new RequestRefused("too-late");
  // One Undo per request, and all its steps or none: the lock makes a second call wait, then find the first one's steps.
  return d.transaction(async (tx) => {
    await firstUndo(tx, workspaceId, [id]);
    return undoDone(tx, w, workspaceId, row, now, opts);
  });
}

/** Holds the Undo of these requests until the transaction `tx` ends, and refuses when one of them was undone already. */
export async function firstUndo(tx: Db, workspaceId: string, ids: string[]) {
  for (const id of [...ids].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`undo:${id}`}, 0))`);
  const [before] = await tx
    .select({ id: requests.id })
    .from(requests)
    .where(and(eq(requests.orgId, workspaceId), inArray(requests.undoes, ids), notInArray(requests.state, ["undone", "refused", "failed", "expired"])))
    .limit(1);
  if (before) throw new RequestRefused("nothing-to-undo", "This was undone already.");
}

/** Asks the reverse of a done request; `d` is the transaction of undoRequest, so a refused step takes all back. */
async function undoDone(d: Db, w: Who, workspaceId: string, row: schema.RequestRow, now: Date, opts: { signer?: Signer | null; shownDigests?: Record<string, unknown> }) {
  const id = row.id;
  const result = ((row.result ?? {}) as { result?: Record<string, unknown> }).result ?? null;
  if (!result || !answersIt(row, result)) throw new RequestRefused("nothing-to-undo");
  let expectOverride: Record<string, unknown> | undefined;
  let neighbourPriority: number | null = null;
  if (row.name === "ticket.set_priority" || row.name === "ticket.move") {
    const near = [result?.ticket_id, result?.old_before].filter(ticketId);
    const rows = near.length
      ? await d
          .select({ id: tickets.id, state: tickets.state, priority: tickets.priority, updatedAt: tickets.updatedAt, updatedRaw: sql<string | null>`${records.data}->>'updated_at'` })
          .from(tickets)
          .leftJoin(records, and(eq(records.bridgeId, tickets.bridgeId), eq(records.orgId, tickets.orgId), eq(records.kind, "ticket"), eq(records.key, sql`${tickets.id}::text`)))
          .where(and(eq(tickets.orgId, workspaceId), eq(tickets.bridgeId, row.bridgeId), inArray(tickets.id, near)))
      : [];
    const t = rows.find((x) => x.id === result?.ticket_id);
    if (!t) throw new RequestRefused("not-found");
    const near1 = rows.find((x) => x.id === result?.old_before);
    neighbourPriority = near1 && ["held", "ready"].includes(near1.state) ? near1.priority : null; // only those stand in line
    // An Undo takes back this request's change and nobody else's. All three times are the Bridge's own clock: the copy
    // must have the change (later than what the request expected) and nothing after it (the result's time, which
    // follows the change at once; one second for rounding).
    const asked = Date.parse(String(row.expect.changed_at ?? ""));
    if (t.updatedAt.getTime() <= asked) throw new RequestRefused("not-yet", "The Bridge has not sent the changed ticket yet. Try Undo again in a moment.");
    if (!row.finishedAt || t.updatedAt.getTime() > row.finishedAt.getTime() + 1000 || t.priority !== result?.priority)
      throw new RequestRefused("changed", "The ticket was changed again since, so there is no Undo. Look at it again.");
    expectOverride = { state: t.state, changed_at: t.updatedRaw ?? t.updatedAt.toISOString() };
  }
  const steps = reverseOf({ name: row.name, args: row.args, result, createdAt: row.createdAt, neighbourPriority, now });
  if (!steps.length) throw new RequestRefused("nothing-to-undo");
  if (row.name === "resume_host")
    await stillResumed(d, workspaceId, row, `host:${result.host}`, copyDiffers(row, now, "The worker was paused again since, so there is no Undo. Look at it again."));
  if (RULES[row.name as RequestName]?.on === "queue") await queueUnchanged(d, workspaceId, row, result, now);
  // An Undo of several steps (a queue's projects back to their queues, then the queue away) is asked whole or not at
  // all: when a later step is refused here, the transaction takes the earlier ones back.
  const asked: { id: string; name: RequestName; args: Record<string, unknown>; expires_at: string }[] = [];
  for (const [i, rev] of steps.entries()) {
    let args = rev.args;
    if (rev.name === "ticket.approve") {
      const digests = opts.shownDigests ?? {};
      args = { tickets: (args.tickets as { id: number }[]).map((t) => ({ id: t.id, digest: digests[String(t.id)] })) };
    }
    const out = await askRequest(d, w, workspaceId, { bridgeId: row.bridgeId, name: rev.name, args }, now, { signer: opts.signer, seq: i, undoes: id, expectOverride: rev.expect ?? expectOverride ?? (RULES[rev.name].on === "queue" ? {} : undefined) });
    asked.push({ id: out.id, name: rev.name, args, expires_at: out.expires_at });
  }
  const last = asked[asked.length - 1];
  return { undone: false as const, requests: asked.map((x) => x.id), asked: { name: last.name, args: last.args }, steps: asked.map(({ id: i, name: n, args: a }) => ({ id: i, name: n, args: a })), expires_at: last.expires_at };
}
