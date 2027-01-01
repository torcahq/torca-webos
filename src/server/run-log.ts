/**
 * The live log of one run as the app reads it (story R3-INGLOGS): lines from the chunks the Bridge sent
 * (`log_chunks`), only where they are contiguous, so chunks that arrived out of order never show a hole or a line in
 * the wrong place. Reading also renews the run's watch (src/server/watch.ts), so the Bridge keeps sending while the
 * page polls, and stops within 30 s after it is gone.
 *
 * Plain relative imports (tests run this file with Node).
 */
import { and, asc, desc, eq, gt, gte, lt, sql } from "drizzle-orm";

import { bridges, chunkLines, ingestState, logChunks, runs } from "../db/schema.ts";
import type { Workspace } from "../db/workspace.ts";
import { segments, type Segment } from "../ingest/logs.ts";
import { MAX_LINES, TAIL_LINES } from "../live/console-limits.ts";
import { claimWatch } from "./watch.ts";

export { MAX_LINES, TAIL_LINES };
/** The copy counts as live while the Bridge was heard from this recently (a watched Bridge calls every 3 s). */
const LIVE_S = 30;

export type LogState = "waiting" | "live" | "ended" | "not_shared" | "not_heard" | "queued";

/** A chunk that reached the app this long after the run ended was sent late (fetched afterwards): its time says nothing. */
const LATE_S = 60;

export type RunLogRead = {
  as_of: string | null;
  job_key: string;
  /**
   * waiting for the Bridge (no line yet) · live · run ended · logs not shared by this Bridge · not_heard (lines held, but
   * the Bridge was not heard for 30 s: nothing is live) · queued (LIVE_CAP consoles of this Bridge are live already)
   */
  state: LogState;
  /** when the Bridge was last heard from; null = never */
  heard_at: string | null;
  /** the first line held (the copy may start later than line 0 when only a run's tail was sent) */
  first: number;
  /** chunks arrive now: the Bridge is connected, was heard from in the last 30 s, and the run has not ended */
  live: boolean;
  /** the Bridge sent the run's last line (the run is finished) */
  end: boolean;
  /** contiguous lines held */
  held: number;
  /** ask with `after=<next>` for what follows */
  next: number;
  /** `n` is the line's index in the run's log; a jump in `n` is a part the copy does not hold */
  lines: { n: number; text: string }[];
  /**
   * When the chunks of these lines reached the app: line `n` and the lines after it (up to the next mark) arrived at
   * `at`. Chunks sent long after the run ended (a log fetched afterwards) have `at` null: their time says nothing.
   */
  marks: { n: number; at: string | null }[];
};

/**
 * The line indexes to read: the last `TAIL_LINES` held, up to MAX_LINES from `after` on, or (with `before`) the last
 * MAX_LINES held before `before` (the reader loads earlier lines).
 */
export function pick(segs: Segment[], after: number | undefined, before?: number): [number, number][] {
  const out: [number, number][] = [];
  if (before !== undefined) {
    let want = MAX_LINES;
    for (const s of [...segs].reverse()) {
      if (want <= 0) break;
      const stop = Math.min(s.stop, before);
      if (stop <= s.start) continue;
      const from = Math.max(s.start, stop - want);
      out.unshift([from, stop]);
      want -= stop - from;
    }
    return out;
  }
  if (after === undefined) {
    let want = TAIL_LINES;
    for (const s of [...segs].reverse()) {
      if (want <= 0) break;
      const from = Math.max(s.start, s.stop - want);
      out.unshift([from, s.stop]);
      want -= s.stop - from;
    }
    return out;
  }
  let want = MAX_LINES;
  for (const s of segs) {
    if (want <= 0 || s.stop <= after) continue;
    const from = Math.max(s.start, after);
    const to = Math.min(s.stop, from + want);
    out.push([from, to]);
    want -= to - from;
  }
  return out;
}

/**
 * Which run a read may name. `ticketId`: only a run of that ticket (the ticket screen asks with it, so a key of another
 * ticket's run reads as "no such run", never as that run's lines). `bridgeId`: only that Bridge's run (a job key is
 * unique per Bridge, not across Bridges).
 */
export type RunScope = { ticketId?: number; bridgeId?: string };

/**
 * One run's log after `after` (undefined: its end). Null when the workspace's copy has no such run (in `scope`).
 *
 * Cost of a read: one query over the run's chunks that returns only numbers (offset, line count, flags, time; the line
 * text is not read), then one over the chunks that overlap the lines asked for. A poll of a long log reads its newest
 * chunk or two, not the whole log.
 */
export async function readRunLog(ws: Workspace, jobKey: string, after: number | undefined, now: Date, scope: RunScope = {}, before?: number): Promise<RunLogRead | null> {
  const { db, of } = ws;
  const [run] = await db
    .select({ bridgeId: runs.bridgeId, orgId: runs.orgId, started: runs.started, durationS: runs.durationS })
    .from(runs)
    .where(of(runs, eq(runs.jobKey, jobKey), scope.ticketId === undefined ? undefined : eq(runs.ticketId, scope.ticketId), scope.bridgeId === undefined ? undefined : eq(runs.bridgeId, scope.bridgeId)))
    .orderBy(desc(runs.seenAt))
    .limit(1);
  if (!run) return null;
  const mine = and(eq(logChunks.bridgeId, run.bridgeId), eq(logChunks.jobKey, jobKey));
  const [meta, [st], [b]] = await Promise.all([
    db
      .select({ offset: logChunks.offset, n: chunkLines(), end: logChunks.end, tail: logChunks.tail, at: logChunks.receivedAt })
      .from(logChunks)
      .where(of(logChunks, mine))
      .orderBy(asc(logChunks.offset)),
    db.select({ share: ingestState.share }).from(ingestState).where(of(ingestState, eq(ingestState.bridgeId, run.bridgeId))),
    db.select({ connected: bridges.connected, lastSeenAt: bridges.lastSeenAt }).from(bridges).where(and(eq(bridges.id, run.bridgeId), eq(bridges.orgId, ws.id))),
  ]);

  // a Bridge that stopped sharing logs: nothing is read, not even lines it sent before (as src/db/ticket-text.ts)
  const notShared = Array.isArray(st?.share) && !st.share.includes("logs");
  const segs = segments(notShared ? [] : meta);
  const end = segs.some((s) => s.end);
  const held = segs.reduce((n, s) => n + s.stop - s.start, 0);
  const heard = Boolean(b?.connected && b.lastSeenAt && now.getTime() - b.lastSeenAt.getTime() <= LIVE_S * 1000);
  // someone is looking: the Bridge sends this run's lines while the watch lives (nothing to ask once it ended), unless
  // LIVE_CAP other consoles of this Bridge are live: then this one is queued and asks again later
  let queued = false;
  if (!end && !notShared) {
    queued = !(await claimWatch(db, { orgId: run.orgId, bridgeId: run.bridgeId }, jobKey, now));
  }
  const live = !end && !notShared && !queued && meta.length > 0 && heard;

  const ranges = pick(segs, after, before);
  const lines: { n: number; text: string }[] = [];
  if (ranges.length) {
    const lo = ranges[0][0];
    const hi = ranges.at(-1)![1];
    // the chunks that overlap [lo, hi); line text is read only here, never logged. The lowest such offset is known from
    // `meta`, so both ends of the offset range bound the index scan (without it, every chunk from line 0 to `hi` is
    // visited, and before the backfill each of their texts is read to count it).
    const from = meta.reduce((m, c) => (c.offset < hi && c.offset + c.n > lo && c.offset < m ? c.offset : m), lo);
    const rows = await db
      .select({ offset: logChunks.offset, lines: logChunks.lines })
      .from(logChunks)
      .where(of(logChunks, mine, gte(logChunks.offset, from), lt(logChunks.offset, hi), gt(sql`${logChunks.offset} + ${chunkLines()}`, lo)))
      .orderBy(asc(logChunks.offset));
    const text = new Map<number, string>();
    for (const r of rows) r.lines.forEach((l, i) => text.has(r.offset + i) || text.set(r.offset + i, String(l)));
    for (const [from, to] of ranges) for (let n = from; n < to; n++) lines.push({ n, text: text.get(n) ?? "" });
  }
  const last = ranges.at(-1)?.[1];
  const newest = meta.reduce<Date | null>((m, c) => (!m || c.at > m ? c.at : m), null);
  // arrival marks: one per chunk that starts inside (or overlaps the start of) what is returned
  const endedAt = run.started && run.durationS !== null ? run.started.getTime() + run.durationS * 1000 : null;
  const marks: { n: number; at: string | null }[] = [];
  if (lines.length) {
    const lo = lines[0].n;
    const hi = lines.at(-1)!.n + 1;
    for (const c of meta) {
      if (c.offset >= hi || c.offset + c.n <= lo) continue;
      const late = c.tail || (endedAt !== null && c.at.getTime() > endedAt + LATE_S * 1000);
      const n = Math.max(c.offset, lo);
      if (marks.at(-1)?.n === n) marks.pop();
      marks.push({ n, at: late ? null : c.at.toISOString() });
    }
  }
  const state: LogState = notShared ? "not_shared" : end ? "ended" : queued ? "queued" : live ? "live" : meta.length > 0 && !heard ? "not_heard" : "waiting";
  return {
    as_of: newest ? newest.toISOString() : null,
    job_key: jobKey,
    state,
    heard_at: b?.lastSeenAt ? b.lastSeenAt.toISOString() : null,
    first: segs[0]?.start ?? 0,
    live,
    end,
    held,
    next: last ?? Math.max(after ?? 0, segs.at(-1)?.stop ?? 0),
    lines,
    marks,
  };
}
