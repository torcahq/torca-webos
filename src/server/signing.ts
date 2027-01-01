/**
 * Signing requests for a Bridge, as `docs/cloud-protocol.md` ("Canonical JSON", "What is signed") of torca says:
 *
 *   signature = Ed25519(prefix || canonical_json(request without its top-level "signature"))
 *
 * The key is REQUEST_SIGNING_KEY: `torca_sk_` + the 32-byte Ed25519 seed in base64url (`npm run key:signing`). It is
 * read from the environment only, kept in this module, and never written to the database, a log, an error, a page or
 * the browser: every error here names the variable, never its value. No key = no requests (`signingOn()` is false)
 * and the app works as before.
 *
 * Plain relative imports only, no Next.js: tests and ingest run this file directly with Node.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign as edSign } from "node:crypto";

export const SIGNING_KEY_PREFIX = "torca_sk_";
const KEY_SHAPE = /^torca_sk_[A-Za-z0-9_-]{43}$/;
/** PKCS#8 wrapper of a raw Ed25519 seed (RFC 8410): the 16 bytes before the 32-byte seed. */
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");
export const REQUEST_PREFIX = "torca.cloud/1 request\n";

export class CanonicalJsonError extends Error {}

/** Canonical JSON text (UTF-8 when encoded): sorted ASCII keys, no whitespace, integers only, JSON.stringify strings. */
export function canonicalJson(value: unknown): string {
  return write(value, "$");
}

function write(v: unknown, where: string): string {
  if (v === null || typeof v === "boolean") return JSON.stringify(v);
  if (typeof v === "string") {
    if (!v.isWellFormed()) throw new CanonicalJsonError(`${where}: lone surrogate`);
    return JSON.stringify(v);
  }
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new CanonicalJsonError(`${where}: only integers within ±(2^53-1)`);
    return Object.is(v, -0) ? "0" : String(v);
  }
  if (Array.isArray(v)) return `[${v.map((x, i) => write(x, `${where}[${i}]`)).join(",")}]`;
  if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    for (const k of keys) if (!/^[\x00-\x7f]*$/.test(k)) throw new CanonicalJsonError(`${where}: non-ASCII key`);
    keys.sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${write(o[k], `${where}.${k}`)}`).join(",")}}`;
  }
  throw new CanonicalJsonError(`${where}: not a JSON value`);
}

/** The bytes a request's signature covers. */
export function signedBytes(request: Record<string, unknown>): Buffer {
  const body = Object.fromEntries(Object.entries(request).filter(([k]) => k !== "signature"));
  return Buffer.from(REQUEST_PREFIX + canonicalJson(body), "utf8");
}

const b64url = (b: Buffer) => b.toString("base64url");

export type Signer = { keyId: string; publicKey: string; sign: (request: Record<string, unknown>) => string };

/** A signer from a raw 32-byte seed. `keyId` defaults to one derived from the public key. */
export function signerFromSeed(seed: Buffer, keyId?: string): Signer {
  if (seed.length !== 32) throw new Error("an Ed25519 seed has 32 bytes");
  const priv: KeyObject = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
  const pub = createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32);
  const publicKey = b64url(pub);
  return {
    keyId: keyId ?? `ui-${b64url(createHash("sha256").update(pub).digest()).slice(0, 12)}`,
    publicKey,
    sign: (request) => b64url(edSign(null, signedBytes(request), priv)),
  };
}

type Env = Record<string, string | undefined>;

let cached: { raw: string; signer: Signer } | null = null;

/**
 * The signer of REQUEST_SIGNING_KEY, or null when it is not set. A value of the wrong shape is an error that names
 * the variable only (so a typo is noticed, and the value is never echoed).
 */
export function envSigner(env: Env = process.env): Signer | null {
  const raw = env.REQUEST_SIGNING_KEY?.trim();
  if (!raw) return null;
  if (cached?.raw === raw) return cached.signer;
  if (!KEY_SHAPE.test(raw)) throw new Error("REQUEST_SIGNING_KEY is not a torca_sk_ key (make one with `npm run key:signing`)");
  const signer = signerFromSeed(Buffer.from(raw.slice(SIGNING_KEY_PREFIX.length), "base64url"));
  cached = { raw, signer };
  return signer;
}

export const signingOn = (env: Env = process.env) => {
  try {
    return envSigner(env) !== null;
  } catch {
    return false;
  }
};

/** What `hello_answer.keys` lists: the current public key, or nothing without a key. */
export function helloKeys(env: Env = process.env): { key_id: string; alg: "ed25519"; public_key: string; not_after: null }[] {
  let s: Signer | null = null;
  try {
    s = envSigner(env);
  } catch {
    s = null; // a bad key offers no key: the Bridge then refuses every request, which is the safe side
  }
  return s ? [{ key_id: s.keyId, alg: "ed25519", public_key: s.publicKey, not_after: null }] : [];
}
