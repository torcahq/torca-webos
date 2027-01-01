/**
 * A browser that signed in before gets a signed cookie. Its tries are counted apart from everybody else's, so a stranger
 * who keeps guessing at a name cannot keep its owner out. It proves nothing else: the password is still needed.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const KNOWN_COOKIE = "torca.known";
export const knownMark = (name: string, secret: string) => createHmac("sha256", secret).update(`known-browser:${name.trim().toLowerCase()}`).digest("base64url");

export function isKnown(name: string, cookie: string | undefined, secret: string): boolean {
  const want = Buffer.from(knownMark(name, secret));
  const got = Buffer.from(cookie ?? "");
  return got.length === want.length && timingSafeEqual(got, want);
}
