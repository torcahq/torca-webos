/**
 * The state of a ticket's pull request, from what the Bridge still sends: the ticket (`state`, `pr_url`) and its landing
 * data (the `result` record: `pr_state`, `conflict_paths`, `gate_state`). No merger record is read. No React here.
 */
export const PR_STATES = ["open", "draft", "merged", "closed", "conflict"] as const;
export type PrState = (typeof PR_STATES)[number];

/** The parts of a ticket's `result` record that tell the pull request's state. */
export type PrResult = { pr_state?: unknown; pr_url?: unknown; conflict_paths?: unknown; gate_state?: unknown };

const word = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");

/**
 * null: the ticket has no pull request (a dash in the row). The Bridge's `pr_state` wins; an open pull request whose landing
 * check names conflicting files, or whose gate says `conflict`, is `conflict`. With no landing data, a ticket in review
 * with a pull request is open, and a done one is merged.
 */
export function prState(t: { state: string; prUrl: string | null }, result?: PrResult | null): PrState | null {
  const reported = word(result?.pr_state);
  const hasPr = Boolean(t.prUrl) || Boolean(result?.pr_url) || reported !== "";
  if (!hasPr) return null;
  const conflict = (Array.isArray(result?.conflict_paths) && result.conflict_paths.length > 0) || word(result?.gate_state) === "conflict";
  if (reported === "merged" || reported === "closed") return reported;
  if (reported === "conflict") return "conflict";
  if (reported === "open" || reported === "draft") return conflict ? "conflict" : reported;
  if (conflict) return "conflict";
  if (t.state === "done") return "merged";
  if (t.state === "in_review") return "open";
  return null;
}

/** The words of the state slot and the PR fact. */
export const prWord = (s: PrState | null | undefined) => (s ? `PR ${s}` : null);
