/**
 * What follows from a workspace's push interval. Pure, with no database or Next.js imports, so the settings form in
 * the browser shows the same numbers the server uses.
 */

/** "30 s", "15 min", "1 h", "2 min 30 s" */
export function duration(s: number): string {
  if (s < 60) return `${s} s`;
  if (s % 3600 === 0) return `${s / 3600} h`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}

/** What follows from the push interval, for the screens and the ingest API. */
export function pushRules(s: { pushIntervalS: number }) {
  const i = s.pushIntervalS;
  return {
    intervalS: i,
    /** "every 15 min" */
    every: `every ${duration(i)}`,
    /** a copy older than this shows the Bridge offline: two missed pushes and a minute of slack */
    staleS: 2 * i + 60,
    /** another connector instance may take over after this long without a push: one interval and a minute */
    takeoverS: i + 60,
  };
}

export type PushRules = ReturnType<typeof pushRules>;
