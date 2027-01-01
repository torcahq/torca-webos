/** Run states that mean "still going" in Prefect, as torca reports them. Plain module: the database code and the tests load it. */
export const ACTIVE_RUN = ["running", "pending", "scheduled", "cancelling", "late"];

/**
 * What the console needs to know about its run (src/live/console-view.tsx): its label, whether the run record says it
 * is over, and how it ended (the last row's badge and sentence). Plain data, so server pages can pass it.
 */
export type ConsoleRunFacts = { label: string; ended: boolean; outcome: { word: string; text?: string } | null };

export function consoleRun(o: { label: string; state: string; outcome?: string | null; verify?: string | null; durationS?: number | null }): ConsoleRunFacts {
  const ended = !ACTIVE_RUN.includes(o.state);
  if (!ended) return { label: o.label, ended, outcome: null };
  const w = (o.outcome ?? o.state).replace(/_/g, " ");
  const took = o.durationS != null ? (o.durationS < 90 ? `${o.durationS} s` : o.durationS < 5400 ? `${Math.round(o.durationS / 60)} min` : `${(o.durationS / 3600).toFixed(1)} h`) : null;
  const text = ["Run ended", took && `after ${took}`, o.verify && `· verify ${o.verify}`].filter(Boolean).join(" ");
  return { label: o.label, ended, outcome: { word: w, text: `${text}.` } };
}
