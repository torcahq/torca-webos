/**
 * The workers of one workspace, each with the load and settings of its `host` record. The record is joined on the
 * same workspace (`ws.of`), the same Bridge and the host's name, so a host never gets another Bridge's or another
 * workspace's numbers. Values are read defensively (src/live/host-load.ts): older records lack the newer fields.
 *
 * Plain relative imports only: the database tests run this file directly with Node.
 */
import { asc, eq, getTableColumns } from "drizzle-orm";

import { factsOf, loadOf, offlineNow, pauseFor, reportAgeNow, settingsOf } from "../live/host-load.ts";
import { pushRules, readSettings } from "../server/settings.ts";
import { hosts, records, syncState } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

/**
 * Who is offline is decided at `now`: a worker whose last report (its own `report_at`) was older than 90 s when its Bridge
 * last synced, or whose Bridge has stopped syncing (`offlineNow`, src/live/host-load.ts). `reportAgeS` stays the age when the copy was
 * made; `ageNowS` is the age at `now`.
 */
export async function readHosts({ id, db, of, sameBridge }: Workspace, now: Date = new Date()) {
  const { staleS } = pushRules(await readSettings(db, id));
  const rows = await db
    .select({ host: getTableColumns(hosts), data: records.data, syncedAt: syncState.syncedAt, pauses: syncState.pauses })
    .from(hosts)
    .leftJoin(records, of(records, eq(records.bridgeId, hosts.bridgeId), eq(records.kind, "host"), eq(records.key, hosts.name)))
    .leftJoin(syncState, of(syncState, sameBridge(syncState, hosts)))
    .where(of(hosts))
    .orderBy(asc(hosts.name));
  return rows.map((r) => {
    const facts = factsOf(r.data);
    const age = { reportAt: facts.report_at, reportAgeS: r.host.reportAgeS, seenAt: r.host.seenAt, syncedAt: r.syncedAt };
    return {
      ...r.host,
      stale: offlineNow({ ...age, stale: r.host.stale }, now, staleS),
      ageNowS: reportAgeNow(age, now),
      load: loadOf(r.data),
      settings: settingsOf(r.data),
      facts,
      pause: pauseFor(r.host.name, r.pauses),
      now,
    };
  });
}
