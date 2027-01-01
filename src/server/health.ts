/** The answer of GET /healthz. Says no more than "ok" and the version: anyone can call it. */
export const WAIT_MS = 2000;

/** `ask` makes one trivial query. The database must answer it within 2 seconds. */
export async function health(ask: () => Promise<unknown>, version: string): Promise<{ status: number; body: { ok: boolean; version?: string } }> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("late")), WAIT_MS)));
    const answer = ask();
    answer.catch(() => {}); // an answer that comes after the time is over is not an error
    await Promise.race([answer, late]);
    return { status: 200, body: { ok: true, version } };
  } catch {
    return { status: 503, body: { ok: false } };
  } finally {
    clearTimeout(timer);
  }
}
