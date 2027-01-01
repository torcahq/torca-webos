/**
 * The Machines screen, `/machines`: one shared row per machine (problems first) with its slot tiles. Tabs: Machines,
 * Timeline (runs per machine over time). It replaces Hosts, Timeline and Limits (docs/ui-rules.md, "Machines"); what the
 * machines did over weeks is in Reports.
 */
import { Card, Empty } from "@/ui/kit";
import { MachineCards } from "@/screens/queues";

import { ActionBar } from "./action-bar";
import { problemsFirst } from "./machine-order";
import { getMachines } from "./queues-live";
import { LinkButton, LiveShell, TabLinks, withProject } from "./screens";
import { TimelineTab } from "./watch";

export const MACHINE_TABS = ["machines", "timeline"] as const;
export type MachineTab = (typeof MACHINE_TABS)[number];
const TAB_LABEL: Record<MachineTab, string> = { machines: "Machines", timeline: "Timeline" };
const RANGES = [
  ["6h", "6 h"],
  ["24h", "24 h"],
  ["7d", "7 d"],
] as const;

/** `/machines?tab=` as a tab; anything else is the Machines tab. */
export const machineTab = (v?: string): MachineTab => ((MACHINE_TABS as readonly string[]).includes(v ?? "") ? (v as MachineTab) : "machines");

export async function LiveMachines({ tab: tabIn, range, project }: { tab?: string; range?: string; project?: string }) {
  const tab = machineTab(tabIn);
  const tabs = MACHINE_TABS.map((t) => ({
    label: TAB_LABEL[t],
    // the own values of a tab (range) are dropped when you leave it; the project stays
    href: withProject(t === "machines" ? "/machines" : `/machines?tab=${t}`, project),
  }));
  const rangeKey = range;
  return (
    <LiveShell
      page="Machines"
      project={project}
      picker={false}
      keep={{ tab: tab === "machines" ? undefined : tab, range: tab === "machines" ? undefined : rangeKey }}
      title="Machines"
      sub="Workers as their last report says · problems first · slots and runs over time"
    >
      {async (now) => {
        const switcher = <TabLinks label="Tab" current={TAB_LABEL[tab]} items={tabs} />;
        if (tab === "machines") {
          const machines = problemsFirst(await getMachines());
          return (
            <div className="@container grid grid-cols-1 gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {switcher}
                <LinkButton href="/queues">Queues</LinkButton>
              </div>
              {machines.length ? (
                <MachineCards
                  machines={machines}
                  now={now}
                  actions={(m) => <ActionBar row kind="machine" h={{ name: m.name, bridge_id: m.bridgeId ?? "", status: m.paused ? "paused" : "idle", draining: m.draining ?? false }} />}
                />
              ) : (
                <Card title="Machines">
                  <Empty title="No worker has reported.">Workers join with torca worker join; they show here after their first report.</Empty>
                </Card>
              )}
            </div>
          );
        }
        const ranges = (
          <TabLinks
            label="Range"
            current={(RANGES.find(([k]) => k === rangeKey) ?? RANGES[1])[1]}
            items={RANGES.map(([k, label]) => ({ label, href: withProject(`/machines?tab=${tab}&range=${k}`, project) }))}
          />
        );
        return (
          <div className="@container grid grid-cols-1 gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {switcher}
              {ranges}
            </div>
            <TimelineTab project={project} range={rangeKey} now={now} />
          </div>
        );
      }}
    </LiveShell>
  );
}
