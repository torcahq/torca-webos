/**
 * Tags of queues (torca 1.10: sorted labels, at most 10, they decide nothing): how a row says them and the filter on
 * /queues, `?tag=a&tag=b` (all must match). No React and no database; Node runs this file in tests.
 */
export const NO_TAGS = "no tags";

/** The one line under a queue's name: "a · b · c", or "no tags". */
export const tagsLine = (tags: readonly string[] | null | undefined) => (tags && tags.length ? tags.join(" · ") : NO_TAGS);

/** The tags in use over these queues, sorted, each once. A tag of one Bridge and the same word on another are one chip. */
export const tagsInUse = (queues: { tags?: readonly string[] | null }[]): string[] => [...new Set(queues.flatMap((q) => q.tags ?? []))].sort();

/** `?tag=` values (one string, a list or nothing) as a clean list: no empty, no repeat. */
export function tagsOf(v: string | string[] | undefined): string[] {
  const all = v === undefined ? [] : Array.isArray(v) ? v : [v];
  return [...new Set(all.map((t) => t.trim()).filter(Boolean))];
}

/** Queues that have every chosen tag. An unknown tag matches none; no tag chosen keeps all. */
export const filterByTags = <Q extends { tags?: readonly string[] | null }>(queues: Q[], chosen: string[]): Q[] =>
  chosen.length ? queues.filter((q) => chosen.every((t) => q.tags?.includes(t))) : queues;

/** /queues with these tags chosen, keeping the rest of the query. */
export function tagHref(query: Record<string, string | undefined>, chosen: string[]): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v && k !== "tag") p.set(k, v);
  for (const t of chosen) p.append("tag", t);
  const s = p.toString();
  return s ? `/queues?${s}` : "/queues";
}

/** The chip's link: the chosen tags with this one added or taken away. */
export const toggleTag = (chosen: string[], tag: string) => (chosen.includes(tag) ? chosen.filter((t) => t !== tag) : [...chosen, tag]);
