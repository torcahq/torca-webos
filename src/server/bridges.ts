/**
 * Bridges and their connection tokens, as Settings → Bridges sees them. Admins add Bridges and create, replace and revoke
 * tokens; members see the list read-only.
 *
 * No Next.js imports: tests run this file directly with Node and pass in who is asking.
 */
import { and, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import * as schema from "../db/schema.ts";
import { createToken, revokeToken, UNUSED_TTL_MS, type NewToken } from "./tokens.ts";

const { bridges, connectionTokens } = schema;
type Db = NodePgDatabase<typeof schema>;

/* ---------- who is asking ---------- */

export type Role = "admin" | "member";
/** The caller, as the server sees it (never as the client says). All null: nobody is signed in. */
export type Who = { userId: string | null; workspaceId: string | null; role: Role | null };

export const isAdmin = (w: Who) => w.role === "admin";

export type Refusal = "signed-out" | "not-admin";
export class RefusedError extends Error {
  readonly why: Refusal;
  constructor(why: Refusal) {
    super({ "signed-out": "Sign in first.", "not-admin": "Only an admin can change this." }[why]);
    this.why = why;
    this.name = "RefusedError";
  }
}

/* ---------- reading ---------- */

export type BridgeStatus = "connected" | "offline" | "never";
export type BridgeView = {
  id: string;
  name: string;
  createdAt: Date;
  status: BridgeStatus;
  lastSeenAt: Date | null;
  /** first 12 characters of the newest live token (display only); null when the Bridge has none */
  tokenPrefix: string | null;
  tokenCreatedAt: Date | null;
  /** the newest live token has not been used yet (it ends 7 days after creation if never used) */
  tokenUnused: boolean;
  lastUsedAt: Date | null;
  liveTokens: number;
};

export const bridgeStatus = (b: { connected: boolean; lastSeenAt: Date | null }): BridgeStatus => (b.connected ? "connected" : b.lastSeenAt ? "offline" : "never");

export const live = (now: Date) =>
  and(isNull(connectionTokens.revokedAt), sql`(${connectionTokens.expiresAt} is null or ${connectionTokens.expiresAt} > ${now})`);

/** The Bridges of one workspace with their token summary, by name. Never returns a token or its hash. */
export async function listBridges(d: Db, orgId: string, now: Date = new Date()): Promise<BridgeView[]> {
  const rows = await d.select().from(bridges).where(eq(bridges.orgId, orgId)).orderBy(bridges.name);
  const tokens = await d
    .select({
      bridgeId: connectionTokens.bridgeId,
      prefix: connectionTokens.prefix,
      createdAt: connectionTokens.createdAt,
      firstUsedAt: connectionTokens.firstUsedAt,
      lastUsedAt: connectionTokens.lastUsedAt,
      live: sql<boolean>`${live(now)}`,
    })
    .from(connectionTokens)
    .where(eq(connectionTokens.orgId, orgId))
    .orderBy(desc(connectionTokens.createdAt));
  return rows.map((b) => {
    const mine = tokens.filter((t) => t.bridgeId === b.id);
    const alive = mine.filter((t) => t.live);
    const newest = alive[0];
    const used = mine.map((t) => t.lastUsedAt).filter((x): x is Date => x !== null);
    return {
      id: b.id,
      name: b.name,
      createdAt: b.createdAt,
      status: bridgeStatus(b),
      lastSeenAt: b.lastSeenAt,
      tokenPrefix: newest?.prefix ?? null,
      tokenCreatedAt: newest?.createdAt ?? null,
      tokenUnused: newest ? !newest.firstUsedAt : false,
      lastUsedAt: used.length ? new Date(Math.max(...used.map((x) => x.getTime()))) : null,
      liveTokens: alive.length,
    };
  });
}

export type TokenView = {
  id: string;
  prefix: string;
  createdAt: Date;
  firstUsedAt: Date | null;
  lastUsedAt: Date | null;
  /** live, or why it ended */
  state: "live" | "revoked" | "ended" | "unused";
  endsAt: Date | null;
};

/** Every token a Bridge of this workspace ever had, newest first (prefix and dates only). Null for another workspace's Bridge. */
export async function bridgeTokens(d: Db, orgId: string, bridgeId: string, now: Date = new Date()): Promise<{ bridge: BridgeView; tokens: TokenView[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(bridgeId)) return null;
  const bridge = (await listBridges(d, orgId, now)).find((b) => b.id === bridgeId);
  if (!bridge) return null;
  const rows = await d
    .select()
    .from(connectionTokens)
    .where(and(eq(connectionTokens.orgId, orgId), eq(connectionTokens.bridgeId, bridgeId)))
    .orderBy(desc(connectionTokens.createdAt));
  const tokens = rows.map((t): TokenView => {
    const unusedEnd = t.firstUsedAt ? null : new Date(t.createdAt.getTime() + UNUSED_TTL_MS);
    const endsAt = [t.expiresAt, unusedEnd].filter((x): x is Date => x !== null).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    const state = t.revokedAt ? "revoked" : endsAt && endsAt <= now ? (unusedEnd && endsAt === unusedEnd ? "unused" : "ended") : "live";
    return { id: t.id, prefix: t.prefix, createdAt: t.createdAt, firstUsedAt: t.firstUsedAt, lastUsedAt: t.lastUsedAt, state, endsAt: t.revokedAt ?? endsAt };
  });
  return { bridge, tokens };
}

/* ---------- changing (admins only) ---------- */

export const BRIDGE_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u;

export class InputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputError";
  }
}

/** The result a token action sends to the browser: the clear token, this once. */
export type ShownToken = { bridgeId: string; bridgeName: string; token: string; prefix: string };

/** The server-side gate of every admin action. Returns the workspace to act on; trusts nothing the browser sent. */
export async function requireAdmin(deps: { who: () => Promise<Who>; db: () => Db }) {
  const w = await deps.who();
  if (!w.userId || !w.workspaceId) throw new RefusedError("signed-out");
  if (!isAdmin(w)) throw new RefusedError("not-admin");
  return { d: deps.db(), orgId: w.workspaceId, userId: w.userId };
}

/** The Bridge actions behind the page, with the caller passed in. The client sends only ids and a name. */
export function bridgeActions(deps: { who: () => Promise<Who>; db: () => Db; now?: () => Date }) {
  const now = () => (deps.now ? deps.now() : new Date());
  const admin = () => requireAdmin(deps);

  async function ownBridge(d: Db, orgId: string, bridgeId: unknown) {
    if (typeof bridgeId !== "string" || !/^[0-9a-f-]{36}$/i.test(bridgeId)) throw new InputError("Unknown Bridge.");
    const [b] = await d.select({ id: bridges.id, name: bridges.name }).from(bridges).where(and(eq(bridges.id, bridgeId), eq(bridges.orgId, orgId))).limit(1);
    if (!b) throw new InputError("Unknown Bridge.");
    return b;
  }

  async function newToken(bridgeId: unknown): Promise<ShownToken> {
    const { d, orgId, userId } = await admin();
    const b = await ownBridge(d, orgId, bridgeId);
    const t: NewToken = await createToken(d, { orgId, bridgeId: b.id, createdBy: userId, now: now() });
    return { bridgeId: b.id, bridgeName: b.name, token: t.token, prefix: t.prefix };
  }

  const cleanName = (name: unknown) => {
    const n = typeof name === "string" ? name.trim() : "";
    if (!BRIDGE_NAME.test(n)) throw new InputError("A name of 1 to 48 letters, digits, spaces, dots, dashes or underscores.");
    return n;
  };

  return {
    /** Adds a Bridge by name. No token yet: "Create token" makes one. */
    async addBridge(name: unknown): Promise<{ id: string; name: string }> {
      const { d, orgId } = await admin();
      const n = cleanName(name);
      const [row] = await d.insert(bridges).values({ orgId, name: n }).onConflictDoNothing().returning({ id: bridges.id, name: bridges.name });
      if (!row) throw new InputError(`There is already a Bridge called “${n}”.`);
      return row;
    },
    /** First token of a Bridge. Same rules as replace: tokens.ts ends any older live token within 24 h. */
    createToken: newToken,
    /** A new token for a Bridge; the old one ends on the first use of the new one, or after 24 h. */
    replaceToken: newToken,
    /** A new name for a Bridge. Its token, its data and its id stay as they are. */
    async rename(bridgeId: unknown, name: unknown): Promise<{ id: string; name: string }> {
      const { d, orgId } = await admin();
      const b = await ownBridge(d, orgId, bridgeId);
      const n = cleanName(name);
      if (n === b.name) return b;
      const [other] = await d.select({ id: bridges.id }).from(bridges).where(and(eq(bridges.orgId, orgId), eq(bridges.name, n))).limit(1);
      if (other) throw new InputError(`There is already a Bridge called “${n}”.`);
      await d.update(bridges).set({ name: n }).where(and(eq(bridges.id, b.id), eq(bridges.orgId, orgId)));
      return { id: b.id, name: n };
    },
    /**
     * Deletes a Bridge with its tokens and everything copied from it (every table's foreign key cascades). Irreversible, so
     * only a Bridge without a live token, and one that has sent data only with its name typed. torca on that machine keeps
     * its own data. One statement checks and deletes: a token made at the same moment keeps the Bridge.
     */
    async remove(bridgeId: unknown, typedName?: unknown): Promise<{ deleted: string }> {
      const { d, orgId } = await admin();
      const b = await ownBridge(d, orgId, bridgeId);
      const [{ lastSeenAt }] = await d.select({ lastSeenAt: bridges.lastSeenAt }).from(bridges).where(eq(bridges.id, b.id));
      if (lastSeenAt && (typeof typedName !== "string" || typedName.trim() !== b.name)) throw new InputError(`Type the name “${b.name}” to delete it.`);
      const hasLive = d.select({ id: connectionTokens.id }).from(connectionTokens).where(and(eq(connectionTokens.orgId, orgId), eq(connectionTokens.bridgeId, b.id), live(now())));
      const gone = await d.delete(bridges).where(and(eq(bridges.id, b.id), eq(bridges.orgId, orgId), notExists(hasLive))).returning({ id: bridges.id });
      if (!gone.length) throw new InputError("This Bridge still has a live token. Revoke it first, then delete the Bridge.");
      return { deleted: b.id };
    },
    /** Revokes every live token of a Bridge. Irreversible: the Bridge needs a new token to send again. */
    async revoke(bridgeId: unknown): Promise<{ revoked: number }> {
      const { d, orgId } = await admin();
      const b = await ownBridge(d, orgId, bridgeId);
      const ids = await d
        .select({ id: connectionTokens.id })
        .from(connectionTokens)
        .where(and(eq(connectionTokens.orgId, orgId), eq(connectionTokens.bridgeId, b.id), isNull(connectionTokens.revokedAt)));
      let revoked = 0;
      for (const { id } of ids) if (await revokeToken(d, { orgId, id, now: now() })) revoked++;
      return { revoked };
    },
  };
}
