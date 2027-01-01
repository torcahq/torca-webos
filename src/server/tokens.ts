/**
 * Connection tokens (`torca_c_…`), the core shared by the token page (R3-ONE-TOKENS) and ingest (R3-ONE-INGEST).
 * .spec/DESIGN-one-path.md §4 "Auth":
 *
 * - A token is `torca_c_` + 43 base64url characters (32 random bytes). It is returned once, by createToken(), and
 *   never stored: the table keeps HMAC-SHA256(TOKEN_HMAC_KEY, token), unique, and the first 12 characters for display.
 * - verifyToken() refuses a wrong shape before any database call, then looks the token up by its HMAC (no cache: a
 *   revoked token fails on the next call). It is refused when revoked, past `expires_at`, never used within 7 days of
 *   its creation, or replaced: a newer token of the same Bridge has been used.
 * - Making a new token for a Bridge ends the older ones 24 hours later at the latest (manual rotation).
 * - bindInstallation() ties a token to the first installation that uses it; another one gets
 *   InstallationConflictError (ingest answers 409).
 *
 * Which role calls what: createToken / revokeToken with the app's database (torca_app); verifyToken / markUsed /
 * bindInstallation with ingest's (torca_ingest), which cannot create tokens. No Next.js imports: ingest may move.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { and, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema.ts";

const { connectionTokens } = schema;

type Db = NodePgDatabase<typeof schema>;

export const TOKEN_PREFIX = "torca_c_";
const TOKEN_SHAPE = /^torca_c_[A-Za-z0-9_-]{43}$/;
const DISPLAY_CHARS = 12;
export const UNUSED_TTL_MS = 7 * 86_400_000;
export const ROTATE_GRACE_MS = 24 * 3_600_000;

/** Cheap check before any database call. */
export const isTokenShape = (t: unknown): t is string => typeof t === "string" && TOKEN_SHAPE.test(t);

/** Every key torca generates names itself: `torca_hk_` marks the token hashing key. */
export const HMAC_KEY_PREFIX = "torca_hk_";

function hmacKey(): Buffer {
  const k = process.env.TOKEN_HMAC_KEY ?? "";
  if (!k.startsWith(HMAC_KEY_PREFIX) || k.length < HMAC_KEY_PREFIX.length + 43)
    throw new Error("TOKEN_HMAC_KEY must be torca_hk_ followed by at least 43 random characters (`npm run key:hmac` makes one)");
  return Buffer.from(k, "utf8");
}

/** HMAC-SHA256(TOKEN_HMAC_KEY, token), hex. The only form of a token the database ever sees. */
export const tokenHmac = (token: string) => createHmac("sha256", hmacKey()).update(token, "utf8").digest("hex");

export type NewToken = { id: string; token: string; prefix: string };

/** Makes a token for one Bridge. The clear token is in the result only; show it once. */
export async function createToken(d: Db, o: { orgId: string; bridgeId: string; createdBy?: string | null; now?: Date }): Promise<NewToken> {
  const now = o.now ?? new Date();
  const token = TOKEN_PREFIX + randomBytes(32).toString("base64url");
  const prefix = token.slice(0, DISPLAY_CHARS);
  const hmac = tokenHmac(token);
  const id = await d.transaction(async (tx) => {
    // older live tokens of this Bridge stop 24 h from now at the latest (or earlier, when the new one is first used)
    const grace = new Date(now.getTime() + ROTATE_GRACE_MS);
    await tx
      .update(connectionTokens)
      .set({ expiresAt: sql`least(coalesce(${connectionTokens.expiresAt}, ${grace}), ${grace})` })
      .where(and(eq(connectionTokens.bridgeId, o.bridgeId), eq(connectionTokens.orgId, o.orgId), isNull(connectionTokens.revokedAt)));
    const [row] = await tx
      .insert(connectionTokens)
      .values({ orgId: o.orgId, bridgeId: o.bridgeId, hmac, prefix, createdBy: o.createdBy ?? null, createdAt: now })
      .returning({ id: connectionTokens.id });
    return row.id;
  });
  return { id, token, prefix };
}

export type VerifiedToken = { id: string; orgId: string; bridgeId: string; scopes: string[]; installationId: string | null; prefix: string };
export type VerifyFailure = "shape" | "unknown" | "revoked" | "expired" | "unused" | "replaced";
export type VerifyResult = ({ ok: true } & VerifiedToken) | { ok: false; reason: VerifyFailure };

/** Checks a presented token. Every failure is a 401 to the caller; `reason` is for logs (never log the token). */
export async function verifyToken(d: Db, token: unknown, now: Date = new Date()): Promise<VerifyResult> {
  if (!isTokenShape(token)) return { ok: false, reason: "shape" };
  const hmac = tokenHmac(token);
  const [row] = await d.select().from(connectionTokens).where(eq(connectionTokens.hmac, hmac)).limit(1);
  // The lookup is by a keyed hash, so its timing tells nothing about the token; compare once more in constant time.
  if (!row || !timingSafeEqual(Buffer.from(row.hmac, "hex"), Buffer.from(hmac, "hex"))) return { ok: false, reason: "unknown" };
  if (row.revokedAt) return { ok: false, reason: "revoked" };
  if (row.expiresAt && row.expiresAt <= now) return { ok: false, reason: "expired" };
  if (!row.firstUsedAt && row.createdAt.getTime() + UNUSED_TTL_MS <= now.getTime()) return { ok: false, reason: "unused" };
  const [newer] = await d
    .select({ id: connectionTokens.id })
    .from(connectionTokens)
    .where(
      and(
        eq(connectionTokens.bridgeId, row.bridgeId),
        ne(connectionTokens.id, row.id),
        isNull(connectionTokens.revokedAt),
        isNotNull(connectionTokens.firstUsedAt),
        or(gt(connectionTokens.createdAt, row.createdAt), and(eq(connectionTokens.createdAt, row.createdAt), gt(connectionTokens.id, row.id))),
      ),
    )
    .limit(1);
  if (newer) return { ok: false, reason: "replaced" };
  return { ok: true, id: row.id, orgId: row.orgId, bridgeId: row.bridgeId, scopes: row.scopes, installationId: row.installationId, prefix: row.prefix };
}

/** Records a use (first and last). */
export async function markUsed(d: Db, id: string, now: Date = new Date()) {
  await d
    .update(connectionTokens)
    .set({ firstUsedAt: sql`coalesce(${connectionTokens.firstUsedAt}, ${now})`, lastUsedAt: now })
    .where(eq(connectionTokens.id, id));
}

/** A second installation presented a token already tied to another one. Ingest answers 409. */
export class InstallationConflictError extends Error {
  readonly status = 409;
  constructor() {
    super("this connection token is tied to another installation");
    this.name = "InstallationConflictError";
  }
}

/** Ties the token to `installationId` on first use (atomic) and records the use; throws for another installation. */
export async function bindInstallation(d: Db, id: string, installationId: string, now: Date = new Date()) {
  if (!installationId) throw new Error("installation id is required");
  const rows = await d
    .update(connectionTokens)
    .set({ installationId, firstUsedAt: sql`coalesce(${connectionTokens.firstUsedAt}, ${now})`, lastUsedAt: now })
    .where(and(eq(connectionTokens.id, id), or(isNull(connectionTokens.installationId), eq(connectionTokens.installationId, installationId))))
    .returning({ id: connectionTokens.id });
  if (!rows.length) throw new InstallationConflictError();
}

/** Revokes a token of a workspace. True if it was live. */
export async function revokeToken(d: Db, o: { orgId: string; id: string; now?: Date }): Promise<boolean> {
  const rows = await d
    .update(connectionTokens)
    .set({ revokedAt: o.now ?? new Date() })
    .where(and(eq(connectionTokens.id, o.id), eq(connectionTokens.orgId, o.orgId), isNull(connectionTokens.revokedAt)))
    .returning({ id: connectionTokens.id });
  return rows.length > 0;
}
