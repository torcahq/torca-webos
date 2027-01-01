/**
 * The five phases of a run, in order: one name, one colour and one sentence each, the same wherever a run is drawn
 * (slot tiles, stage track, map). The legend stands above the machines, so the colours never have to be guessed.
 */
/** `solid` is written out in full: Tailwind leaves out a theme colour whose name it does not find in the source. */
export const PHASES = [
  { name: "claimed", solid: "var(--color-phase-claimed)", what: "a machine took the ticket" },
  { name: "preparing", solid: "var(--color-phase-preparing)", what: "gets the code and the tools ready" },
  { name: "agent", solid: "var(--color-phase-agent)", what: "the AI agent does the work" },
  { name: "verifying", solid: "var(--color-phase-verifying)", what: "tests and checks run on the result" },
  { name: "publishing", solid: "var(--color-phase-publishing)", what: "pushes the branch, opens the pull request" },
] as const;

/** The phase's colours; undefined for a word that is no phase (a merge test is just "running"). */
export function phaseTone(word: string): { solid: string; tint: string; text: string } | undefined {
  const solid = PHASES.find((p) => p.name === word)?.solid;
  if (!solid) return undefined;
  return { solid, tint: `color-mix(in srgb, ${solid} 18%, white)`, text: `color-mix(in srgb, ${solid} 45%, var(--color-ink))` };
}

/** Name, colour and meaning of each phase, in the order a run goes through them. */
export function PhaseLegend() {
  return (
    <ol aria-label="Phases of a run, in order" className="grid grid-cols-1 gap-x-4 gap-y-1.5 px-4 py-2.5 text-[12.5px] @[560px]:grid-cols-2 @[900px]:grid-cols-5">
      {PHASES.map((p, i) => (
        <li key={p.name} className="grid min-w-0 grid-cols-[0.875rem_minmax(0,1fr)] gap-x-2">
          <span className="mt-1 h-2.5 w-3.5 rounded-[2px]" style={{ background: p.solid }} aria-hidden />
          <span className="min-w-0">
            <span className="num font-medium">
              {i + 1}. {p.name}
            </span>{" "}
            <span className="text-ink-2 @[900px]:block">{p.what}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}
