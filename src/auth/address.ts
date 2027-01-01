/** The address people open this app at (TORCA_WEB_URL). It decides whether cookies are marked Secure. No Next.js imports. */
export const DEFAULT_URL = "http://localhost:3310";
export const appUrl = () => process.env.TORCA_WEB_URL?.trim().replace(/\/+$/, "") || DEFAULT_URL;
/** Browsers drop Secure cookies on plain http (except on localhost), so they are only used with an https address. */
export const secureCookies = () => appUrl().startsWith("https://");

/** The port people reach on the server itself: in a container that is the published one (TORCA_WEB_PORT), else the one the app listens on. */
export const serverPort = (env: Record<string, string | undefined> = process.env) => env.TORCA_WEB_PORT?.trim() || env.PORT?.trim() || "3310";
