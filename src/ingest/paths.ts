/**
 * Which addresses need a signed-in user. The connector's calls (`/connect/v1/*`) authenticate with a connection token: a
 * Bridge has no browser session, and a redirect to sign-in would stop every Bridge. No Next.js imports.
 */
export const CONNECT_PREFIX = "/connect/v1/";
const OPEN = ["/sign-in", "/setup", "/healthz"];

export const needsLogin = (pathname: string) => !pathname.startsWith(CONNECT_PREFIX) && !OPEN.includes(pathname);
