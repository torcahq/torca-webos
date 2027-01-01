/** What the "Connect torca" screen shows, from the facts it knows. Pure, so tests can run it. */
export type ConnectState =
  | "no-bridge" // ask for a name
  | "no-token" // a Bridge exists without a live token: make one
  | "token-made" // the token is on screen now
  | "token-failed" // the Bridge was added but its token could not be made: try the token again
  | "has-token"; // after a reload the token is gone: offer a new one

export function connectState(f: { bridge: { hasToken: boolean } | null; madeToken: boolean; tokenFailed: boolean }): ConnectState {
  if (f.madeToken) return "token-made";
  if (!f.bridge) return "no-bridge";
  if (f.tokenFailed) return "token-failed";
  return f.bridge.hasToken ? "has-token" : "no-token";
}
