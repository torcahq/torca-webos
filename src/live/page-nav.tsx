"use client";

/**
 * Paging by page number, for a list read with limit and offset: "Page [3] of 161", Previous / Next and a page size
 * of 10 | 25 | 50. Reusable by any list that pages that way (the keyset `Pager` in ./pager.tsx stays for the long,
 * growing lists). The page and the size live in the URL (`pageParam`, `sizeParam`) next to every other query value;
 * every link here changes only its own values, so filters, project, search and `?open=` stay. A chosen size is also
 * written to a cookie (`remember`), which the server reads when the URL names no size.
 *
 * It never fetches: the server renders the page it is given and this only builds links. A live refresh re-reads the
 * same URL, so the reader stays on the same page.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId } from "react";

import { pageAfterResize } from "@/db/needs-window";

import { btn, useHref } from "./pager";

const fmt = (n: number) => n.toLocaleString("en-US");

/** How long a chosen size is remembered in this browser: a year. */
const REMEMBER_S = 365 * 24 * 3600;

export function PageNav({
  page,
  pages,
  size,
  sizes,
  total,
  noun = "records",
  pageParam = "page",
  sizeParam = "size",
  remember,
}: {
  /** the page shown (already clamped by the server) and how many there are */
  page: number;
  pages: number;
  size: number;
  /** the sizes offered, e.g. [10, 25, 50] */
  sizes: readonly number[];
  total: number;
  noun?: string;
  pageParam?: string;
  sizeParam?: string;
  /** cookie name that remembers the chosen size in this browser */
  remember?: string;
}) {
  const href = useHref();
  const router = useRouter();
  const id = useId();
  const num = (p: number) => (p <= 1 ? null : String(p)); // page 1 is the plain URL
  const to = (p: number) => href({ [pageParam]: num(p) });
  const first = (page - 1) * size + 1;
  const last = Math.min(page * size, total);
  const cur = "bg-accent-bg text-accent shadow-[inset_0_0_0_1px_var(--color-accent)]";
  const idle = "bg-surface text-ink hover:bg-sunken";
  return (
    <nav aria-label="Pages" className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1 border-t border-rule px-4 py-2 text-[13px]">
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          const raw = String(new FormData(e.currentTarget).get("page") ?? "").trim();
          const v = Number(raw);
          if (!raw || !Number.isFinite(v)) return;
          router.push(to(Math.min(Math.max(1, Math.trunc(v)), pages)), { scroll: false });
        }}
      >
        <label htmlFor={id} className="text-ink-2">
          Page
        </label>
        {/* keyed on the page: arriving on another page shows its number, not what was typed */}
        <input
          key={page}
          id={id}
          name="page"
          type="number"
          inputMode="numeric"
          min={1}
          max={pages}
          step={1}
          defaultValue={page}
          className="num min-h-7 w-16 rounded-[7px] bg-surface px-2 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-line)] pointer-coarse:min-h-11 pointer-coarse:w-20"
        />
        <span className="num text-ink-2">of {fmt(pages)}</span>
        <button type="submit" className={`${btn} pointer-coarse:min-w-11 justify-center ${idle}`}>
          Go
        </button>
      </form>
      <span className="num text-ink-3" aria-live="polite">
        {total === 0 ? `0 ${noun}` : `${fmt(first)}–${fmt(last)} of ${fmt(total)}`}
      </span>
      <div role="group" aria-label="Per page" className="flex items-center gap-1.5">
        <span className="text-ink-3">Per page</span>
        {sizes.map((n) => (
          <Link
            key={n}
            href={href({ [sizeParam]: String(n), [pageParam]: num(pageAfterResize(page, size, n)) })}
            scroll={false}
            aria-current={n === size ? "true" : undefined}
            onClick={() => {
              if (remember) document.cookie = `${remember}=${n}; path=/; max-age=${REMEMBER_S}; samesite=lax`;
            }}
            className={`${btn} min-w-7 justify-center pointer-coarse:min-w-11 ${n === size ? cur : idle}`}
          >
            {n}
          </Link>
        ))}
      </div>
      <span className="ml-auto flex gap-2">
        {page > 1 ? (
          <Link href={to(page - 1)} scroll={false} className={`${btn} ${idle}`} rel="prev">
            ← Previous
          </Link>
        ) : (
          <span className={`${btn} text-ink-3`} aria-disabled="true">
            ← Previous
          </span>
        )}
        {page < pages ? (
          <Link href={to(page + 1)} scroll={false} className={`${btn} ${idle}`} rel="next">
            Next →
          </Link>
        ) : (
          <span className={`${btn} text-ink-3`} aria-disabled="true">
            Next →
          </span>
        )}
      </span>
    </nav>
  );
}
