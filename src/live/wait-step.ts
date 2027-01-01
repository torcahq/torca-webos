/** What the "wait for the first data" screen shows, from the state. Pure, so tests can run it. */

/** nothing: no call yet · hello: the Bridge said hello, no data yet · data: tickets or machines arrived */
export type BridgeProgress = { state: "nothing" | "hello" | "data"; tickets: number; machines: number };

/** Plain words for the state. (The screen adds the two commands after "hello".) */
export function waitWords(p: BridgeProgress): string {
  if (p.state === "nothing") return "Waiting for the connect command on the Bridge machine";
  if (p.state === "hello") return "Connected. Waiting for the first data.";
  return `Receiving data: ${p.tickets} ${p.tickets === 1 ? "ticket" : "tickets"}, ${p.machines} ${p.machines === 1 ? "machine" : "machines"}`;
}

export const STALL_MS = 2 * 60 * 1000;

/** Two minutes without the state moving on: time to show what to check. Data never stalls. */
export const stalled = (state: BridgeProgress["state"], sinceMs: number) => state !== "data" && sinceMs >= STALL_MS;
