/** The web address (TORCA_WEB_URL) against the address the browser really used. Pure: text in, answer out. */

const parse = (a: string): URL | null => {
  try {
    return new URL(a.trim());
  } catch {
    return null;
  }
};

/** True when both are the same place: same scheme, host and port. A trailing slash and the case of the host do not matter. localhost and 127.0.0.1 are not the same: cookies do not cross between them. */
export function sameAddress(configured: string, used: string): boolean {
  const a = parse(configured);
  const b = parse(used);
  if (!a || !b) return configured.trim().replace(/\/+$/, "") === used.trim().replace(/\/+$/, "");
  return a.origin === b.origin;
}

export const tunnelCommand = (port: string) => `ssh -L ${port}:localhost:${port} your-server`;
