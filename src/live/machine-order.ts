import { HOST_PROBLEM_WORDS } from "./format.ts";

/** Problems first (offline, not logged in, paused, no new work), then by name. */
export function problemsFirst<T extends { name: string; status: string }>(rows: T[]): T[] {
  const order = (m: T) => (HOST_PROBLEM_WORDS.includes(m.status) ? 0 : 1);
  return [...rows].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
}
