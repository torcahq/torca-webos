/**
 * Keyset (cursor) paging, the one way every long list pages: in the database, on a stable order that ends in a unique
 * tie-breaker, at most PAGE_MAX rows a page. Plain relative imports only: the database tests run this file with Node.
 *
 * A cursor is opaque to callers: base64url of {l: list, d: direction, k: sort key of the row it starts after or
 * before, s: when paging started}. It only ever adds a condition on the sort key to a query that is already scoped to
 * the caller's workspace and filters, so it can narrow what a caller sees but never widen it. A cursor that does not
 * decode, names another list or carries values of the wrong type is a BadCursor (the API answers 400).
 */
import { sql, type SQL } from "drizzle-orm";

/** Most rows on one page, in the UI and in the API. */
export const PAGE_MAX = 100;
/** Counts stop here: past it a total is "more than COUNT_CAP" (an exact count would read every matching row). */
export const COUNT_CAP = 10_000;

export class BadCursor extends Error {}

/** The page, or "bad" when its cursor is not one this list gave out (an edited or very old link). */
export async function tryPage<T>(p: Promise<T>): Promise<T | "bad"> {
  try {
    return await p;
  } catch (e) {
    if (e instanceof BadCursor) return "bad";
    throw e;
  }
}

/** The type of each part of a sort key, as the cursor carries it and as Postgres compares it. */
export type KeyType = "timestamptz" | "uuid" | "int" | "text";
export type KeyPart = { expr: SQL; type: KeyType };
export type KeyValue = string | number;

export type Cursor = { list: string; dir: "after" | "before"; key: KeyValue[]; since?: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

function valid(v: unknown, t: KeyType): v is KeyValue {
  if (t === "int") return typeof v === "number" && Number.isSafeInteger(v);
  if (typeof v !== "string") return false;
  if (t === "uuid") return UUID.test(v);
  if (t === "timestamptz") return ISO.test(v) && !Number.isNaN(Date.parse(v));
  return v.length <= 1000;
}

export function encodeCursor(c: Cursor): string {
  const body: Record<string, unknown> = { l: c.list, d: c.dir === "after" ? "a" : "b", k: c.key };
  if (c.since) body.s = c.since;
  return Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
}

/** The cursor of `list` with a key of `types`; undefined when `raw` is empty; BadCursor when it is anything else. */
export function decodeCursor(raw: string | undefined | null, list: string, types: KeyType[]): Cursor | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (raw.length > 2000 || !/^[A-Za-z0-9_-]+$/.test(raw)) throw new BadCursor("cursor is not one this list gave out");
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    throw new BadCursor("cursor is not one this list gave out");
  }
  const b = body as { l?: unknown; d?: unknown; k?: unknown; s?: unknown };
  if (!b || typeof b !== "object" || b.l !== list) throw new BadCursor(`cursor belongs to another list than ${list}`);
  if (b.d !== "a" && b.d !== "b") throw new BadCursor("cursor has no direction");
  if (!Array.isArray(b.k) || b.k.length !== types.length || !b.k.every((v, i) => valid(v, types[i]))) throw new BadCursor("cursor does not fit this list's order");
  if (b.s !== undefined && !(typeof b.s === "string" && valid(b.s, "timestamptz"))) throw new BadCursor("cursor has a bad start time");
  return { list, dir: b.d === "a" ? "after" : "before", key: b.k as KeyValue[], since: b.s as string | undefined };
}

/** `(a, b, c) <op> (x, y, z)`: Postgres row comparison, which a composite index in the same order serves. */
export function keyCompare(parts: KeyPart[], op: "<" | ">", key: KeyValue[]): SQL {
  const left = sql.join(parts.map((p) => p.expr), sql`, `);
  const right = sql.join(parts.map((p, i) => sql`${key[i]}::${sql.raw(p.type === "int" ? "integer" : p.type)}`), sql`, `);
  return sql`(${left}) ${sql.raw(op)} (${right})`;
}

/** `order by` for every part of the key, newest (largest) first or, for a previous page, oldest first. */
export const keyOrder = (parts: KeyPart[], dir: "desc" | "asc"): SQL => sql.join(parts.map((p) => sql`${p.expr} ${sql.raw(dir)}`), sql`, `);

/** A count that stops at COUNT_CAP + 1: {n, exact}. `n` is COUNT_CAP when there are more. */
export type Total = { n: number; exact: boolean };
export const capped = (n: number): Total => (n > COUNT_CAP ? { n: COUNT_CAP, exact: false } : { n, exact: true });

export type Page<R> = {
  rows: R[];
  /** 1-based place of the first row in the whole list; null when it is past COUNT_CAP */
  start: number | null;
  next: string | null;
  prev: string | null;
  /** when paging started (page 1 was read); carried by every cursor of this paging */
  since: string;
  /** the cursor asked for a page that has nothing now (rows were removed or moved) */
  emptyLater: boolean;
};

/**
 * One page of a list. The caller gives a query that applies its own scope and filters and adds `keyCond`, sorts by
 * `order` and takes `limit` rows; and a count of matching rows that come before a key (for "101–200"), capped.
 */
export async function keysetPage<R>(o: {
  list: string;
  parts: KeyPart[];
  cursor: Cursor | undefined;
  limit: number;
  keyOf: (r: R) => KeyValue[];
  fetch: (keyCond: SQL | undefined, order: SQL, limit: number) => Promise<R[]>;
  /** matching rows strictly before `keyCond`'s key, up to COUNT_CAP + 1 */
  countBefore: (keyCond: SQL) => Promise<number>;
  now?: Date;
}): Promise<Page<R>> {
  const { parts, cursor, limit } = o;
  const since = cursor?.since ?? (o.now ?? new Date()).toISOString();
  const mk = (dir: "after" | "before", key: KeyValue[]) => encodeCursor({ list: o.list, dir, key, since });
  let rows: R[];
  let hasNext: boolean;
  let hasPrev: boolean;
  if (!cursor || cursor.dir === "after") {
    const got = await o.fetch(cursor ? keyCompare(parts, "<", cursor.key) : undefined, keyOrder(parts, "desc"), limit + 1);
    hasNext = got.length > limit;
    rows = got.slice(0, limit);
    hasPrev = !!cursor && (rows.length ? true : (await o.fetch(keyCompare(parts, ">", cursor.key), keyOrder(parts, "asc"), 1)).length > 0);
  } else {
    const got = await o.fetch(keyCompare(parts, ">", cursor.key), keyOrder(parts, "asc"), limit + 1);
    hasPrev = got.length > limit;
    rows = got.slice(0, limit).reverse();
    hasNext = rows.length ? true : (await o.fetch(keyCompare(parts, "<", cursor.key), keyOrder(parts, "desc"), 1)).length > 0;
  }
  let start: number | null = 1;
  if (rows.length && cursor) {
    const before = await o.countBefore(keyCompare(parts, ">", o.keyOf(rows[0])));
    start = before > COUNT_CAP ? null : before + 1;
    hasPrev = before > 0;
  }
  return {
    rows,
    start,
    next: hasNext && rows.length ? mk("after", o.keyOf(rows[rows.length - 1])) : null,
    prev: hasPrev && rows.length ? mk("before", o.keyOf(rows[0])) : null,
    since,
    emptyLater: !!cursor && rows.length === 0,
  };
}

/** Text for SQL LIKE, with its wildcards and the escape character taken literally (escape character: backslash). */
export const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** A search as typed: trimmed, inner spaces collapsed, at most 200 characters; undefined when empty. */
export function cleanSearch(q: string | undefined | null): string | undefined {
  const s = (q ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return s ? s : undefined;
}

/** Limit as asked: 1 … PAGE_MAX, PAGE_MAX when not given. */
export function pageLimit(v: number | undefined) {
  return v === undefined ? PAGE_MAX : Math.min(Math.max(1, v), PAGE_MAX);
}
