/**
 * Limits guesses of a password: so many tries per name in a rolling minute; a right password clears the count. There is no
 * limit over all names together, because a stranger could fill it and keep everybody out; many wrong tries at once only
 * make each further one slower. Kept in memory: one installation is one server process. No client address is used,
 * because without a known proxy in front a sender can write any address it likes. No imports.
 */
const WINDOW_MS = 60_000;
export const PER_NAME = 8;
export const BUSY = 60;
export const SLOW_MS = 1000;
const MAX_NAMES = 5_000;

export function makeTries(now: () => number = Date.now) {
  const seen = new Map<string, number[]>();
  let all: number[] = [];
  const keyOf = (name: string) => name.trim().toLowerCase().slice(0, 100);
  const fresh = (l: number[]) => l.filter((x) => now() - x < WINDOW_MS);
  return {
    /** Counts one try before the password is looked at. `ok: false` = too many for this name; `waitMs` = wait this long first. */
    begin(name: string): { ok: boolean; waitMs: number } {
      const key = keyOf(name);
      const mine = fresh(seen.get(key) ?? []);
      if (mine.length >= PER_NAME) return { ok: false, waitMs: 0 };
      all = fresh(all).slice(-BUSY);
      const waitMs = all.length >= BUSY ? SLOW_MS : 0;
      all.push(now());
      seen.set(key, [...mine, now()]);
      if (seen.size > MAX_NAMES) for (const [k, l] of seen) if (!fresh(l).length) seen.delete(k);
      return { ok: true, waitMs };
    },
    /** The password was right: this name starts again. */
    clear(name: string) {
      seen.delete(keyOf(name));
    },
  };
}

const g = globalThis as unknown as { torcaTries?: ReturnType<typeof makeTries> };
export const tries = () => (g.torcaTries ??= makeTries());
export const TOO_MANY = "Too many tries. Wait a minute, then try again.";
