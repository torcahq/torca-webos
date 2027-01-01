import { getSessionCookie } from "better-auth/cookies";
import { type NextRequest, NextResponse } from "next/server";

import { needsLogin } from "./ingest/paths";

/**
 * Login is required everywhere but on the sign-in and setup pages. This is the quick check (is there a session cookie at
 * all?): pages send a visitor to sign-in, the app API answers 401. Whether the session is real is checked by every
 * page, API route and action itself (src/auth/access.ts).
 *
 * The connector's calls `/connect/v1/*` authenticate with their connection token (src/ingest/), never with a login.
 */
export default function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname;
  if (!needsLogin(path) || getSessionCookie(req, { cookiePrefix: "torca" })) return NextResponse.next();
  if (path.startsWith("/api/")) return NextResponse.json({ error: { code: "unauthorized", message: "Sign in first." } }, { status: 401 });
  return NextResponse.redirect(new URL("/sign-in", req.url));
}

export const config = {
  matcher: ["/((?!_next|connect/v1/|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)", "/api/(.*)"],
};
