/**
 * A repository's address as this app may show it: no user name, password, query or fragment. The Bridge sends it clean
 * (torca refuses a credential in an address), and an older or changed Bridge must not be trusted to. Anything that is
 * not the address of a server (a path on a machine, `file:`) is null.
 */
const SCP = /^(?:[^@/:\s\\]+@)?([A-Za-z0-9][A-Za-z0-9.-]+):([A-Za-z0-9_./~-]+)$/;

export function cleanAddress(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const text = v.trim();
  if (!text.includes("://")) {
    const m = SCP.exec(text);
    return m && !m[2].startsWith("/") ? `git@${m[1]}:${m[2]}` : null;
  }
  try {
    const u = new URL(text);
    if (!["http:", "https:", "ssh:"].includes(u.protocol) || !u.host) return null;
    return `${u.protocol}//${u.host}${u.pathname}`;
  } catch {
    return null;
  }
}
