import type { ReactNode } from "react";

import { List, ListHead, ListRow, StageTrack, When } from "@/ui/kit";

import type { RunRow } from "./data";
import { ACTIVE_RUN } from "./run-states";
import { ageS, dur, iso, stageOf, word } from "./format";
import { WAITING_FOR_MACHINE } from "./row-map";
import { PeekLink } from "./peek";

const runCols = "7rem 12rem 7rem 7rem";
/** the same without the Host slot: a list of one machine's runs says the machine once */
const runColsHostless = "12rem 7rem 7rem";

/** What a run row needs; the runs of the Runs page and those of a worker's page both have it (or map to it). */
export type RunRowLike = Pick<RunRow, "jobKey" | "state" | "phase" | "title" | "ticketId" | "project" | "runner" | "started" | "durationS"> & { attempt?: string | null; host?: string | null };

/**
 * The runs list, shared by Overview, Runs, a ticket's page and a worker's page. `hostless`: every row is on the same
 * machine, so its slot is left out. `lastSeen`: the machine is offline, its running runs say "last seen running".
 * `project` is accepted for symmetry with the other rows; peek links keep the URL's own project.
 */
export function RunRows({ rows, now, empty, hostless = false, lastSeen = false }: { rows: RunRowLike[]; now: Date; empty: ReactNode; project?: string; hostless?: boolean; lastSeen?: boolean }) {
  if (!rows.length) return <div className="px-4 py-4">{empty}</div>;
  const cols = hostless ? runColsHostless : runCols;
  return (
    <>
      <ListHead labels={hostless ? ["Stage", "Started", "Run time"] : ["Host", "Stage", "Started", "Run time"]} columns={cols} wide="lg" />
      <List>
        {rows.map((r) => {
          const st = stageOf(r.phase);
          const active = ACTIVE_RUN.includes(r.state);
          const took = active ? ageS(r.started, now) : r.durationS;
          const label = r.title ?? r.jobKey;
          const peek = "block truncate hover:text-accent hover:underline aria-[current=true]:text-accent";
          const cells = [
            { label: "Host", value: r.host ? <PeekLink kind="host" id={r.host} className="text-accent hover:underline">{r.host}</PeekLink> : undefined },
            { label: "Stage", value: active && st ? <StageTrack stage={st.stage} /> : active ? (r.phase ?? WAITING_FOR_MACHINE) : undefined },
            { label: "Started", value: r.started ? <When iso={iso(r.started)} now={now.toISOString()} /> : undefined },
            { label: "Run time", value: dur(took), title: active ? "still running" : undefined },
          ];
          return (
            <ListRow
              key={r.jobKey}
              status={lastSeen && active ? "last seen running" : word(r.state)}
              name={
                <PeekLink kind="run" id={r.jobKey} className={peek} title={label}>
                  {label}
                </PeekLink>
              }
              context={[r.ticketId !== null ? `#${r.ticketId}` : null, r.project, r.attempt, r.runner].filter(Boolean).join(" · ")}
              columns={cols}
              wide="lg"
              cells={hostless ? cells.slice(1) : cells}
              actions={
                <PeekLink kind="run" id={r.jobKey} className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-[7px] bg-surface px-2.5 text-[13px] font-medium whitespace-nowrap text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11" label={`View run ${r.attempt ?? ""} of #${r.ticketId ?? "?"}`}>
                  View
                </PeekLink>
              }
            />
          );
        })}
      </List>
    </>
  );
}
