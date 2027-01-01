/**
 * Live run logs, `/connect/v1/logs` of torca.cloud/1 (story R3-INGLOGS, spec §3.4–3.5): stores one chunk of a run's
 * lines and says which offset it wants next, or `stop` when nobody watches the run any more.
 *
 * - A chunk is stored as sent; a repeat (same Bridge, run and offset) is ignored, never merged. An empty chunk that
 *   does not end the run (the connector's "which offset?" call) is not stored.
 * - Only a run of the token's own Bridge (in its copy, `runs`) is accepted; any other is refused (`unavailable`).
 * - Chunks may arrive in any order. Readers use only lines that are contiguous (`segments()`): the block from line 0,
 *   and the block a `tail` chunk (the last lines of a failed run) starts.
 *
 * Never logs or returns line text. No Next.js imports.
 */
import { and, asc, eq } from "drizzle-orm";

import { chunkLines, ingestState, logChunks, runs } from "../db/schema.ts";
import { isWatched } from "../server/watch.ts";
import { LIMITS, Refusal } from "./protocol.ts";
import { needsResync, type Db, type Owner } from "./store.ts";

export type LogsIn = { epoch: string; run_id: string; offset: number; lines?: string[]; end?: boolean; tail?: boolean };

/* ---------- contiguous lines (pure) ---------- */

/** What a reader needs of a stored chunk: where it starts, how many lines, and its flags. */
export type ChunkMeta = { offset: number; n: number; end: boolean; tail: boolean };
/** Lines [start, stop) held without a gap; `end`: it holds the chunk that ends the run. */
export type Segment = { start: number; stop: number; end: boolean };

/** Every maximal run of contiguous lines, in order (overlapping or touching chunks join). */
export function allSegments(chunks: ChunkMeta[]): (Segment & { tail: boolean })[] {
  const out: (Segment & { tail: boolean })[] = [];
  for (const c of [...chunks].sort((a, b) => a.offset - b.offset)) {
    const last = out.at(-1);
    if (last && c.offset <= last.stop) {
      last.stop = Math.max(last.stop, c.offset + c.n);
      last.end ||= c.end;
      last.tail ||= c.tail;
    } else out.push({ start: c.offset, stop: c.offset + c.n, end: c.end, tail: c.tail });
  }
  return out;
}

/** The blocks a reader may show: the one from line 0, and any block that holds a `tail` chunk. */
export function segments(chunks: ChunkMeta[]): Segment[] {
  return allSegments(chunks)
    .filter((s) => s.start === 0 || s.tail)
    .map(({ start, stop, end }) => ({ start, stop, end }));
}

/** The offset after the highest line held contiguously from line 0: what the service wants next. */
export const nextOffset = (chunks: ChunkMeta[]) => allSegments(chunks).find((s) => s.start === 0)?.stop ?? 0;

/* ---------- the call ---------- */

/** Refused before the database: a chunk over LIMITS.max_log_chunk_bytes (line text, UTF-8). */
export function checkChunkSize(m: LogsIn) {
  let bytes = 0;
  for (const l of m.lines ?? []) bytes += Buffer.byteLength(l, "utf8");
  if (bytes > LIMITS.max_log_chunk_bytes) throw new Refusal("too_large", `a log chunk is over ${LIMITS.max_log_chunk_bytes} bytes of lines`);
}

export type LogsResult = { stored: boolean; nextOffset: number; stop: boolean; lines: number };

export async function storeChunk(d: Db, o: Owner, m: LogsIn, now: Date): Promise<LogsResult> {
  const lines = m.lines ?? [];
  return d.transaction(async (tx) => {
    const [st] = await tx.select({ epoch: ingestState.epoch, instanceId: ingestState.instanceId }).from(ingestState).where(eq(ingestState.bridgeId, o.bridgeId));
    // "unavailable" is tried again later; the next sync asks for the new hello
    if (!st || needsResync(st)) throw new Refusal("unavailable", "this Bridge's copy is not here yet: sync first");
    if (!st.instanceId) throw new Refusal("other_instance", "say hello first: no connector instance is registered for this Bridge");
    if (st.epoch !== m.epoch) throw new Refusal("bad_request", "this chunk belongs to another epoch of the store; say hello again");
    // the run must be in this Bridge's own copy; the same key under another Bridge is not this one's
    const [run] = await tx
      .select({ k: runs.jobKey })
      .from(runs)
      .where(and(eq(runs.bridgeId, o.bridgeId), eq(runs.orgId, o.orgId), eq(runs.jobKey, m.run_id)))
      .limit(1);
    // "unavailable" (a code every torca knows): sync the run first, or it is not this Bridge's; the connector tries
    // again at its next pass and never sends the lines anywhere else
    if (!run) throw new Refusal("unavailable", "this run is not in this Bridge's copy: sync it first");

    // An empty chunk that does not end the run carries nothing: the connector's first call after a (re)start only asks
    // which offset is wanted. Storing it would hold that offset and hide the real chunk sent next.
    const ins =
      lines.length === 0 && !m.end
        ? []
        : await tx
            .insert(logChunks)
            .values({ ...o, jobKey: m.run_id, offset: m.offset, lines, nLines: lines.length, end: m.end ?? false, tail: m.tail ?? false, receivedAt: now })
            .onConflictDoNothing()
            .returning({ offset: logChunks.offset });
    const held = await tx
      .select({ offset: logChunks.offset, n: chunkLines(), end: logChunks.end, tail: logChunks.tail })
      .from(logChunks)
      .where(and(eq(logChunks.bridgeId, o.bridgeId), eq(logChunks.jobKey, m.run_id)))
      .orderBy(asc(logChunks.offset));
    // a tail chunk is sent once, unasked; any other chunk only while someone still has the log open
    const stop = !m.tail && !(await isWatched(tx, o.bridgeId, m.run_id, now));
    return { stored: ins.length > 0, nextOffset: nextOffset(held), stop, lines: lines.length };
  });
}
