/**
 * Who is looking at a run's log right now (story R3-INGLOGS, spec §3.4–3.5). Opening a run's log registers a watch
 * with a 30 s life; every poll of the log route renews it, so a closed page stops counting within 30 s.
 *
 * - The app (role torca_app) writes watches: renewWatch().
 * - Ingest (role torca_ingest) reads them: `sync` and `hello` answer `log:<job key>` topics for the Bridge's live
 *   watches and, while there is one, an interval of at most 3 s; a log chunk of a run nobody watches gets `stop`.
 *
 * Plain relative imports, no Next.js: src/ingest/ uses this file.
 */
import { and, asc, eq, gt, lt, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "../db/schema.ts";
import { ingestState, logWatches } from "../db/schema.ts";

/** any Drizzle handle on this schema: a pool or a transaction */
type Db = NodePgDatabase<typeof schema>;
type Owner = { orgId: string; bridgeId: string };

/** How long one poll keeps a watch alive. */
export const WATCH_S = 30;
/** The sync interval while someone watches (spec §3.5 "Watched"). */
export const WATCHED_INTERVAL_S = 3;
/** A Bridge's topic list is bounded, whatever the number of open pages. */
const MAX_TOPICS = 50;

/** Live consoles per Bridge (the worker design's cap): a further reader is queued and its console updates every 30 s. */
export const LIVE_CAP = 8;

/**
 * May this run be watched now? Yes when it already is, or when the Bridge has fewer than LIVE_CAP live watches. The
 * Bridge's call budget (240 a minute) is shared by every live console, so the ninth waits for one to close.
 */
export async function mayWatch(d: Db, bridgeId: string, jobKey: string, now: Date): Promise<boolean> {
  const rows = await d
    .select({ k: logWatches.jobKey })
    .from(logWatches)
    .where(and(eq(logWatches.bridgeId, bridgeId), gt(logWatches.expiresAt, now)))
    .orderBy(asc(logWatches.jobKey))
    .limit(MAX_TOPICS);
  return rows.length < LIVE_CAP || rows.some((r) => r.k === jobKey);
}

/**
 * mayWatch() and renewWatch() as one step: the check and the write run in one transaction under a lock per Bridge, so
 * readers that open consoles at the same moment cannot each see seven live watches and all add theirs (the cap would
 * be passed, and with it the Bridge's 240 calls a minute). False: queued, nothing written.
 */
export async function claimWatch(d: Db, o: Owner, jobKey: string, now: Date): Promise<boolean> {
  return d.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`torca.log_watches:${o.bridgeId}`}, 0))`);
    if (!(await mayWatch(tx, o.bridgeId, jobKey, now))) return false;
    await renewWatch(tx, o, jobKey, now);
    return true;
  });
}

/** Registers or renews the watch of one run: it lives WATCH_S from `now`. Expired watches of that Bridge go too. */
export async function renewWatch(d: Db, o: Owner, jobKey: string, now: Date) {
  const expiresAt = new Date(now.getTime() + WATCH_S * 1000);
  await d
    .insert(logWatches)
    .values({ ...o, jobKey, expiresAt })
    .onConflictDoUpdate({ target: [logWatches.bridgeId, logWatches.jobKey], set: { expiresAt, orgId: o.orgId } });
  await d.delete(logWatches).where(and(eq(logWatches.bridgeId, o.bridgeId), lt(logWatches.expiresAt, new Date(now.getTime() - 3600_000))));
}

/** True while someone has this run's log open. */
export async function isWatched(d: Db, bridgeId: string, jobKey: string, now: Date) {
  const [w] = await d
    .select({ k: logWatches.jobKey })
    .from(logWatches)
    .where(and(eq(logWatches.bridgeId, bridgeId), eq(logWatches.jobKey, jobKey), gt(logWatches.expiresAt, now)))
    .limit(1);
  return Boolean(w);
}

/**
 * The runs of one Bridge someone watches now, as topics. None when the Bridge said in `hello` that it does not share
 * logs (it would refuse them anyway).
 */
export async function logTopics(d: Db, bridgeId: string, now: Date) {
  const rows = await d
    .select({ k: logWatches.jobKey })
    .from(logWatches)
    .leftJoin(ingestState, eq(ingestState.bridgeId, logWatches.bridgeId))
    .where(and(eq(logWatches.bridgeId, bridgeId), gt(logWatches.expiresAt, now), sql`(${ingestState.share} is null or 'logs' = any(${ingestState.share}))`))
    .orderBy(asc(logWatches.jobKey))
    .limit(MAX_TOPICS);
  return rows.map((r) => ({ name: `log:${r.k}`, since: null, args: {} }));
}

/** The next sync interval: the workspace's, or WATCHED_INTERVAL_S while anything is watched. */
export const intervalFor = (everyS: number, watched: boolean) => (watched ? Math.min(everyS, WATCHED_INTERVAL_S) : everyS);
