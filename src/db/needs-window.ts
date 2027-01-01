/**
 * Offset paging for a short, bounded list read by page number ("Page 3 of 161"): the Overview's "Needs you". No imports:
 * Node runs this file directly in tests. Everything that comes from a URL or a cookie is checked here before it reaches
 * a query; the query itself only ever sees a size from NEEDS_SIZES and an offset computed by `pageWindow`.
 */

/** The page sizes a reader can choose. */
export const PAGE_SIZES = [10, 25, 50] as const;
export type PageSize = (typeof PAGE_SIZES)[number];
export const DEFAULT_PAGE_SIZE: PageSize = 10;
/** The largest page number accepted from a URL (a bound on the offset, whatever the data holds). */
export const PAGE_NUMBER_MAX = 1_000_000;

/** A size as typed in a URL or cookie: only 10, 25 or 50; anything else is undefined (the caller picks the default). */
export function sizeOf(v: unknown): PageSize | undefined {
  const s = typeof v === "number" ? String(v) : v;
  return typeof s === "string" ? PAGE_SIZES.find((n) => String(n) === s) : undefined;
}

/** A page number as typed in a URL: a whole number 1 … PAGE_NUMBER_MAX; anything else is page 1. */
export function pageOf(v: unknown): number {
  const s = typeof v === "number" ? String(v) : v;
  if (typeof s !== "string" || !/^\d{1,7}$/.test(s)) return 1;
  const n = Number(s);
  return n >= 1 && n <= PAGE_NUMBER_MAX ? n : 1;
}

export type PageWindow = { page: number; pages: number; size: PageSize; offset: number; limit: number };

/** The page that exists nearest to `page` for `total` records, and the offset and limit that read it. */
export function pageWindow(total: number, page: number, size: PageSize): PageWindow {
  const n = Number.isSafeInteger(total) && total > 0 ? total : 0;
  const pages = Math.max(1, Math.ceil(n / size));
  const p = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  return { page: p, pages, size, offset: (p - 1) * size, limit: size };
}

/** The page that holds the row a reader was looking at when the size changes (the first row of the old page). */
export function pageAfterResize(page: number, size: number, newSize: number): number {
  return Math.floor(((Math.max(1, page) - 1) * size) / newSize) + 1;
}
