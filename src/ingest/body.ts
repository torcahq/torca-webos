/**
 * Reads a call's body with a byte cap: refused before parsing when it is larger than LIMITS.max_body_bytes, counted
 * while it arrives and, for `Content-Encoding: gzip`, counted again while it is unpacked (a small packed body that
 * expands past the limit is refused, and unpacking stops at the limit). No Next.js imports.
 */
import { gunzipSync } from "node:zlib";

import { LIMITS, Refusal } from "./protocol.ts";

const tooLarge = (what: string) => new Refusal("too_large", `${what} is over ${LIMITS.max_body_bytes} bytes`);

/** The raw bytes as sent, at most `cap` of them. */
async function readCapped(req: Request, cap: number): Promise<Buffer> {
  const declared = req.headers.get("content-length");
  if (declared && /^\d+$/.test(declared) && Number(declared) > cap) throw tooLarge("the body");
  if (!req.body) return Buffer.alloc(0);
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > cap) {
      await reader.cancel().catch(() => {});
      throw tooLarge("the body");
    }
    parts.push(value);
  }
  return Buffer.concat(parts, n);
}

/** The unpacked body, at most LIMITS.max_body_bytes. */
export async function readBody(req: Request): Promise<Buffer> {
  const cap = LIMITS.max_body_bytes;
  const encoding = (req.headers.get("content-encoding") ?? "identity").trim().toLowerCase();
  if (encoding !== "identity" && encoding !== "gzip" && encoding !== "x-gzip")
    throw new Refusal("bad_request", `content-encoding ${encoding.slice(0, 40)} is not supported; send gzip or none`);
  const raw = await readCapped(req, cap);
  if (encoding === "identity") return raw;
  try {
    // maxOutputLength stops inflating at the cap instead of filling memory first
    return gunzipSync(raw, { maxOutputLength: cap });
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError) throw tooLarge("the unpacked body");
    throw new Refusal("bad_request", "the body is not valid gzip");
  }
}

/** Parses JSON text; the top level must be an object. */
export function parseJson(bytes: Buffer): Record<string, unknown> {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Refusal("bad_request", "the body is not JSON in UTF-8");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Refusal("bad_request", "the body must be a JSON object");
  return v as Record<string, unknown>;
}
