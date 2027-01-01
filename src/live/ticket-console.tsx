"use client";

/**
 * The console of a ticket screen: only this ticket's runs, newest first, one shown, with a run switcher when there are
 * several (`r3 · task failed`, `r2 · timeout`, …). Never one joined stream. The list comes from the server
 * (src/db/ticket-console.ts) and every read carries the ticket and Bridge, which the log route checks against the run: a
 * key that is not this ticket's answers "no such run" and none of its lines are sent. The choice is also checked here, so
 * state never names a run outside the list.
 */
import { useState } from "react";

import { Card } from "@/ui/kit";

import { ConsoleView } from "./console-view";
import { word } from "./format";
import { pickRun } from "./pick-run";
import { consoleRun } from "./run-states";

export type ConsoleRun = { jobKey: string; label: string; state: string; host: string | null; startedAt: string | null; tookS: number | null };

export function TicketConsole({ ticketId, bridgeId, runs, initial, height }: { ticketId: number; bridgeId: string; runs: ConsoleRun[]; initial?: string; height?: string }) {
  const [wanted, setWanted] = useState(initial);
  const current = pickRun(runs, wanted);
  const run = runs.find((r) => r.jobKey === current);
  if (!run || !current)
    return (
      <Card title="Console">
        <p className="py-6 text-center text-[13px] text-ink-small">No run yet, so no console. It shows here when torca starts one for this ticket.</p>
      </Card>
    );
  return (
    <div className="grid min-w-0 gap-3">
      {runs.length > 1 && (
        <div role="group" aria-label={`Runs of ticket ${ticketId}, newest first`} className="flex max-w-full flex-wrap gap-1 justify-self-start rounded-[9px] bg-surface p-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
          {runs.map((r) => (
            <button
              key={r.jobKey}
              type="button"
              aria-pressed={r.jobKey === current}
              onClick={() => setWanted(r.jobKey)}
              title={r.host ? `on ${r.host}` : undefined}
              className="num min-h-7 rounded-[6px] px-3 text-[13px] whitespace-nowrap text-ink-2 aria-pressed:bg-accent-bg aria-pressed:font-semibold aria-pressed:text-accent pointer-coarse:min-h-11"
            >
              {r.label} · {word(r.state)}
            </button>
          ))}
        </div>
      )}
      <ConsoleView
        key={current}
        source={{ jobKey: current, ticket: ticketId, bridge: bridgeId }}
        run={consoleRun({ label: `${run.label} of #${ticketId}${run.host ? ` · ${run.host}` : ""}`, state: run.state, durationS: run.tookS })}
        height={height}
      />
    </div>
  );
}
