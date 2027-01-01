"use client";

import Link from "next/link";

import { everyOf, FILTER_LABEL, FILTERS, filterCounts, type Counts, type Filter } from "./queue-progress";
import { useHref } from "./pager";

const target = "min-h-7 pointer-coarse:min-h-11";

/** The state chips, in the address (`?state=`); the page and the open panel stay as they are, the page number is dropped. */
export function StateChips({ counts, current }: { counts: Counts; current: Filter | null }) {
  const href = useHref();
  const all = everyOf(counts);
  const n = filterCounts(counts);
  const chip = (on: boolean) => `inline-flex ${target} items-center gap-1.5 rounded-[7px] px-2.5 text-[13px] ${on ? "bg-accent-bg font-semibold text-accent shadow-[inset_0_0_0_1px_var(--color-accent)]" : "text-ink-2 shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken"}`;
  return (
    <nav aria-label="Filter by state" className="flex flex-wrap gap-1.5">
      <Link href={href({ state: null, page: null })} scroll={false} aria-current={current === null ? "true" : undefined} className={chip(current === null)}>
        All <span className="num">{all}</span>
      </Link>
      {FILTERS.filter((f) => n[f] > 0 || f === current).map((f) => (
        <Link key={f} href={href({ state: f, page: null })} scroll={false} aria-current={current === f ? "true" : undefined} className={chip(current === f)}>
          {FILTER_LABEL[f]} <span className="num">{n[f]}</span>
        </Link>
      ))}
    </nav>
  );
}

