/**
 * The Hosts list: the shared `MachineRow` for every worker, slots in this order: name · state · slots (used of most) ·
 * CPU · memory · torca version · agents with their CLI versions · last report. A value the worker did not report keeps its slot and shows "—". A click opens the
 * worker in the side panel, whose key links to its page.
 */
import type { readHosts } from "@/db/hosts";
import { MachineHead, MachineRow, type MachineRowData } from "@/ui/rows";

import { hostWord } from "./format";
import { gb, pct } from "./host-panel";
import { cliVersion, hostWhy, slotsHelp, slotsMaxOf } from "./host-load";

export type HostRowData = Awaited<ReturnType<typeof readHosts>>[number];

/** What a worker did not report as a percent but did report in GB (records from before `mem_pct`): "37.8 GB free". */
const memoryShort = (free: number | null, total: number | null) => (free !== null ? `${gb(free)} free` : total !== null ? `${gb(total)} in all` : undefined);

const withVersion = (name: string, version: string | null | undefined) => [name, cliVersion(version)].filter(Boolean).join(" ");

/**
 * A worker as the shared `MachineRow` shows it: name · state · slots · CPU · memory · torca · agents · last report. A value the
 * worker did not report is null (a dash); an offline worker's CPU and memory are not shown as if they were current.
 * `peek` is its id in the side panel (the Bridge follows the name only when two Bridges have a worker of that name).
 */
export function machineRowOf(h: HostRowData, peek: string): MachineRowData {
  const why = hostWhy(h);
  return {
    name: h.name,
    peek,
    state: hostWord(h),
    why: `${why ?? "takes work"}. ${slotsHelp(h.settings?.slots_mode)}`,
    slots: `${h.slotsUsed} of ${slotsMaxOf(h.load, h.settings) ?? h.slotsLimit}`,
    cpu: h.stale ? null : pct(h.load.cpu_pct),
    memory: h.stale ? null : (pct(h.load.mem_pct) ?? memoryShort(h.load.memory_free_gb, h.load.memory_total_gb)) || null,
    torca: h.facts.version,
    agents: h.runners.map((r) => `${withVersion(r.name, h.facts.runners.find((x) => x.name === r.name)?.version)}${r.authenticated === false ? " (not logged in)" : r.available ? "" : " (missing)"}`).join(", ") || null,
    lastReport: h.reportAgeS === null ? null : `${h.reportAgeS} s before the copy`,
  };
}

/** The Hosts list: one `MachineRow` per worker. */
export function HostRows({ rows }: { rows: HostRowData[]; now?: Date }) {
  const count = new Map<string, number>();
  for (const h of rows) count.set(h.name, (count.get(h.name) ?? 0) + 1);
  return (
    <div className="@container">
      <MachineHead />
      <div className="divide-y divide-rule">
        {rows.map((h) => (
          <MachineRow key={`${h.bridgeId}/${h.name}`} m={machineRowOf(h, (count.get(h.name) ?? 0) > 1 ? `${h.name}@${h.bridgeId}` : h.name)} />
        ))}
      </div>
    </div>
  );
}
