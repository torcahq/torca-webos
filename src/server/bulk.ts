/**
 * Approving many held tickets at once (the Held page) and taking it all back with one Undo.
 *
 * - The browser sends each selected ticket with the digest the page showed for it (`{ bridge, id, digest }`). Each one is
 *   checked here against the copy: still there, still held, its text shared, and the digest still the one shown. A
 *   ticket that fails is skipped with its reason and never sent; the protocol's Bridge skips it again if its text
 *   changed between the copy and the Bridge.
 * - The rest go out per Bridge as `ticket.approve` requests of at most 50 tickets each (the protocol's limit), every one
 *   checked, signed and stored by askRequest, all in one transaction: a bulk approval is asked whole or not at all.
 * - Undo covers every request of it: before they went out, none is sent; once the Bridge did them, `ticket.hold` of the
 *   tickets each approved, except those whose agent has started meanwhile (the copy shows them claimed, running or
 *   later): holding stops no agent, so those are named instead. Once per request, and whole or not at all.
 *
 * No Next.js imports: the tests run this file directly with Node.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { ticketsNow } from "../db/held.ts";
import * as schema from "../db/schema.ts";
import { workspace } from "../db/workspace.ts";
import type { Who } from "./bridges.ts";
import { askRequest, bridgeOf, checkWho, firstUndo, RequestRefused, sharesText, takenNames, ULID, UNDO_DONE_MS } from "./requests.ts";
import type { Signer } from "./signing.ts";

type Db = NodePgDatabase<typeof schema>;
const { bridges, requests } = schema;

/** At most this many tickets in one bulk approval (20 requests of 50: what one status read of the page follows). */
export const BULK_MAX = 1000;
/** The protocol: 1 to 50 tickets per `ticket.approve`. */
export const PER_REQUEST = 50;
/** The largest body the bulk route takes (1000 tickets with a 64-character digest each fit easily). */
export const BULK_BYTES = 262_144;

export type Skip = { bridge_id: string; id: number; reason: string };
export const SKIP = {
  gone: "It is not in the copy any more.",
  notHeld: (state: string) => `It is not held any more: it is ${state.replace(/_/g, " ")} now.`,
  noText: "Its text has not been shown here, so it cannot be approved here.",
  notTaken: "Its Bridge takes no approvals from here.",
  notShared: "Its Bridge does not share ticket texts.",
  changed: "Its text changed after you selected it. Look at it again.",
} as const;

const DIGEST = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The selection as sent, checked member by member; null when anything does not fit. */
export function checkSelection(raw: unknown): { bridge: string; id: number; digest: string }[] | null {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > BULK_MAX) return null;
  const out: { bridge: string; id: number; digest: string }[] = [];
  const seen = new Set<string>();
  for (const t of raw) {
    if (!isObj(t) || Object.keys(t).some((k) => !["bridge", "id", "digest"].includes(k))) return null;
    if (typeof t.bridge !== "string" || !UUID.test(t.bridge) || typeof t.id !== "number" || !Number.isSafeInteger(t.id) || t.id < 1 || typeof t.digest !== "string" || !DIGEST.test(t.digest)) return null;
    const k = `${t.bridge}/${t.id}`;
    if (seen.has(k)) return null;
    seen.add(k);
    out.push({ bridge: t.bridge, id: t.id, digest: t.digest });
  }
  return out;
}

/** Splits a list into pieces of at most `n`. */
export function chunks<T>(xs: T[], n = PER_REQUEST): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

export type BulkAsked = { id: string; bridge_id: string; tickets: number[]; not_before: string; expires_at: string };

/** Checks every selected ticket, then asks the approvals. Throws RequestRefused when nothing may be asked. */
export async function approveMany(d: Db, w: Who, workspaceId: string, raw: unknown, now: Date, opts: { signer?: Signer | null } = {}) {
  const sel = checkSelection(raw);
  if (!sel) throw new RequestRefused("bad-args");
  // the caller first, then every Bridge named must be this workspace's: nothing is read for anyone else
  await checkWho(d, w, workspaceId);
  const named = [...new Set(sel.map((s) => s.bridge))];
  const mine = await d.select({ id: bridges.id }).from(bridges).where(and(eq(bridges.orgId, workspaceId), inArray(bridges.id, named)));
  if (mine.length !== named.length) throw new RequestRefused("no-bridge");
  const ws = workspace(workspaceId, d as Parameters<typeof workspace>[1]);
  const skipped: Skip[] = [];
  const byBridge = new Map<string, { id: number; digest: string }[]>();
  for (const s of sel) (byBridge.get(s.bridge) ?? byBridge.set(s.bridge, []).get(s.bridge)!).push({ id: s.id, digest: s.digest });
  const go: { bridge: string; tickets: { id: number; digest: string }[] }[] = [];
  // Bridges in one order, so that two bulk approvals never wait for each other's lock
  for (const [bridge, list] of [...byBridge].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const b = await bridgeOf(d, workspaceId, bridge);
    const not = !b.epoch || !takenNames(b).includes("ticket.approve") ? SKIP.notTaken : !sharesText(b) ? SKIP.notShared : null;
    if (not) {
      skipped.push(...list.map((t) => ({ bridge_id: bridge, id: t.id, reason: not })));
      continue;
    }
    const now_ = new Map((await ticketsNow(ws, bridge, list.map((t) => t.id))).map((t) => [t.id, t]));
    const ok: { id: number; digest: string }[] = [];
    for (const t of list) {
      const c = now_.get(t.id);
      const reason = !c ? SKIP.gone : c.state !== "held" ? SKIP.notHeld(c.state) : !c.digest ? SKIP.noText : c.digest !== t.digest ? SKIP.changed : null;
      if (reason) skipped.push({ bridge_id: bridge, id: t.id, reason });
      else ok.push(t);
    }
    for (const c of chunks(ok)) go.push({ bridge, tickets: c });
  }
  const asked = await d.transaction(async (tx) => {
    const out: BulkAsked[] = [];
    for (const [seq, g] of go.entries()) {
      const r = await askRequest(tx, w, workspaceId, { bridgeId: g.bridge, name: "ticket.approve", args: { tickets: g.tickets } }, now, { signer: opts.signer, seq });
      out.push({ id: r.id, bridge_id: g.bridge, tickets: g.tickets.map((t) => t.id), not_before: r.not_before, expires_at: r.expires_at });
    }
    return out;
  });
  return { requests: asked, skipped, selected: sel.length };
}

/**
 * Undo of a bulk approval: every request named must be the caller's own `ticket.approve`. All of them waiting: none is
 * sent. Any still on its way: nothing is done yet ("not-yet"). Otherwise, per request the Bridge did, `ticket.hold` of
 * the tickets it approved that have not started.
 */
export async function undoMany(d: Db, w: Who, workspaceId: string, rawIds: unknown, now: Date, opts: { signer?: Signer | null } = {}) {
  if (!Array.isArray(rawIds) || rawIds.length < 1 || rawIds.length > BULK_MAX / PER_REQUEST || !rawIds.every((x) => typeof x === "string" && ULID.test(x))) throw new RequestRefused("bad-args");
  await checkWho(d, w, workspaceId);
  const ids = [...new Set(rawIds as string[])];
  return d.transaction(async (tx) => {
    await firstUndo(tx, workspaceId, ids);
    // the Bridges first, then their requests: the order ingest locks them in, so neither ever waits for the other in a ring
    const on = tx.select({ id: requests.bridgeId }).from(requests).where(and(eq(requests.orgId, workspaceId), inArray(requests.id, ids), eq(requests.askedBy, w.userId!)));
    await tx.select({ id: bridges.id }).from(bridges).where(and(eq(bridges.orgId, workspaceId), inArray(bridges.id, on))).orderBy(bridges.id).for("update");
    // the rows stay as read here until the end: ingest sends none of them meanwhile
    const rows = await tx.select().from(requests).where(and(eq(requests.orgId, workspaceId), inArray(requests.id, ids), eq(requests.askedBy, w.userId!))).orderBy(requests.createdAt, requests.id).for("update");
    if (rows.length !== ids.length || rows.some((r) => r.name !== "ticket.approve")) throw new RequestRefused("not-found", "No such request of yours.");
    if (rows.some((r) => r.state === "sent")) throw new RequestRefused("not-yet");
    if (rows.some((r) => r.state === "done" && now.getTime() > r.createdAt.getTime() + UNDO_DONE_MS)) throw new RequestRefused("too-late");
    const waiting = rows.filter((r) => r.state === "waiting").map((r) => r.id);
    if (waiting.length) await tx.update(requests).set({ state: "undone" }).where(and(eq(requests.orgId, workspaceId), inArray(requests.id, waiting), eq(requests.state, "waiting")));
    const ws = workspace(workspaceId, tx as unknown as Parameters<typeof workspace>[1]);
    const holds: BulkAsked[] = [];
    const started: Skip[] = [];
    for (const r of rows.filter((x) => x.state === "unknown"))
      for (const t of (r.args as { tickets?: { id: number }[] }).tickets ?? []) started.push({ bridge_id: r.bridgeId, id: t.id, reason: "The Bridge could not say whether it was approved. Look at it." });
    const done = rows.filter((x) => x.state === "done").sort((a, b) => (a.bridgeId < b.bridgeId ? -1 : a.bridgeId > b.bridgeId ? 1 : 0));
    for (const r of done) {
      const res = ((r.result ?? {}) as { result?: { approved?: unknown } }).result;
      const named = new Set((r.args as { tickets?: { id: number }[] }).tickets?.map((t) => t.id));
      const approved = Array.isArray(res?.approved) ? res.approved.filter((x): x is number => named.has(x as number)) : [];
      if (!approved.length) continue;
      const copy = new Map((await ticketsNow(ws, r.bridgeId, approved)).map((t) => [t.id, t.state]));
      const back: number[] = [];
      for (const id of approved) {
        const st = copy.get(id);
        if (st && !["held", "ready", "retry"].includes(st)) started.push({ bridge_id: r.bridgeId, id, reason: `Its agent has started (${st.replace(/_/g, " ")}); Undo does not stop it.` });
        else back.push(id);
      }
      if (!back.length) continue;
      const out = await askRequest(tx, w, workspaceId, { bridgeId: r.bridgeId, name: "ticket.hold", args: { ticket_ids: back } }, now, { signer: opts.signer, undoes: r.id, seq: holds.length });
      holds.push({ id: out.id, bridge_id: r.bridgeId, tickets: back, not_before: out.not_before, expires_at: out.expires_at });
    }
    return { never_sent: waiting.length, requests: holds, started };
  });
}
