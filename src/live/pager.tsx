"use client";

/**
 * Paging and search, the same on every long list. The page lives in the URL (`?cursor=` or a list's own name when a
 * screen holds two lists) together with the filters, the search and the open record; every link here keeps all of
 * them and changes only its own value. Changing the search drops the list's cursor: back to page 1.
 */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

const fmt = (n: number) => n.toLocaleString("en-US");

/** The current URL with `set` applied (a null value removes the key). */
export function useHref() {
  const path = usePathname();
  const params = useSearchParams();
  return (set: Record<string, string | null>) => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(set)) {
      if (v === null || v === "") q.delete(k);
      else q.set(k, v);
    }
    const s = q.toString();
    return s ? `${path}?${s}` : path;
  };
}

export const btn = "inline-flex min-h-7 items-center rounded-[7px] px-2.5 text-[13px] font-medium whitespace-nowrap shadow-[inset_0_0_0_1px_var(--color-line)] pointer-coarse:min-h-11";

/**
 * "1–100 of 2,324" · Previous · Next, at the foot of the list's card. Both buttons always hold their place; one that
 * cannot be used is shown greyed. `total` null = not counted; `exact: false` = "more than".
 */
export function Pager({
  param = "cursor",
  start,
  count,
  total,
  next,
  prev,
  noun = "records",
  limit = 100,
}: {
  param?: string;
  /** the page size: a previous page that starts at row 1 is page 1 */
  limit?: number;
  start: number | null;
  count: number;
  total: { n: number; exact: boolean } | null;
  next: string | null;
  prev: string | null;
  noun?: string;
}) {
  const href = useHref();
  const range = count === 0 ? `0 ${noun}` : start === null ? `${fmt(count)} ${noun}, past the first ${fmt(10_000)}` : `${fmt(start)}–${fmt(start + count - 1)}`;
  const of = total === null || count === 0 ? "" : total.exact ? ` of ${fmt(total.n)}` : ` of more than ${fmt(total.n)}`;
  // the page before the second one is page 1 itself: its link carries no cursor, so it reads as the plain list
  const prevHref = prev ? href({ [param]: start !== null && start - 1 <= limit ? null : prev }) : null;
  return (
    <nav aria-label="Pages" className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-rule px-4 py-2 text-[13px]">
      <span className="num text-ink-2" aria-live="polite">
        {range}
        {of}
      </span>
      <span className="ml-auto flex gap-2">
        {prevHref ? (
          <Link href={prevHref} className={`${btn} bg-surface text-ink hover:bg-sunken`} rel="prev">
            ← Previous
          </Link>
        ) : (
          <span className={`${btn} text-ink-3`} aria-disabled="true">
            ← Previous
          </span>
        )}
        {next ? (
          <Link href={href({ [param]: next })} className={`${btn} bg-surface text-ink hover:bg-sunken`} rel="next">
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

/** A link to page 1 of a list: the same URL without the list's cursor (and, when asked, without search or filters). */
export function FirstPageLink({ param = "cursor", drop = [], children }: { param?: string; drop?: string[]; children: React.ReactNode }) {
  const href = useHref();
  return (
    <Link href={href(Object.fromEntries([param, ...drop].map((k) => [k, null])))} className={`${btn} bg-surface text-ink hover:bg-sunken`}>
      {children}
    </Link>
  );
}

/**
 * Search box: what is typed goes to the URL (`?q=`) 300 ms after the last key, or at once on Enter; the list's cursor
 * goes (back to page 1). Replaces the history entry while typing, so Back leaves the page rather than each letter.
 */
export function SearchBox({ label, placeholder, param = "q", reset = ["cursor"] }: { label: string; placeholder: string; param?: string; reset?: string[] }) {
  const router = useRouter();
  const href = useHref();
  const params = useSearchParams();
  const inUrl = params.get(param) ?? "";
  const [value, setValue] = useState(inUrl);
  const box = useRef<HTMLInputElement>(null);
  const id = useId();
  // the URL changed from elsewhere (a "clear search" link, Back): show it, unless someone is typing
  useEffect(() => {
    if (document.activeElement !== box.current) setValue(inUrl);
  }, [inUrl]);
  const go = (v: string) => {
    const t = v.replace(/\s+/g, " ").trim();
    if (t === inUrl.trim()) return;
    router.replace(href({ [param]: t || null, ...Object.fromEntries(reset.map((k) => [k, null])) }), { scroll: false });
  };
  useEffect(() => {
    const timer = setTimeout(() => go(value), 300);
    return () => clearTimeout(timer);
    // only the typed value starts the timer
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <form
      role="search"
      className="flex w-full min-w-0 items-center gap-2 @[700px]:w-auto"
      onSubmit={(e) => {
        e.preventDefault();
        go(value);
      }}
    >
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input
        ref={box}
        id={id}
        type="search"
        value={value}
        maxLength={200}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        className="min-h-8 w-full min-w-0 rounded-[7px] bg-surface px-2.5 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line)] placeholder:text-ink-3 pointer-coarse:min-h-11 @[700px]:w-80"
        autoComplete="off"
        spellCheck={false}
      />
    </form>
  );
}

/**
 * A filter with too many values for a select (groups, releases): a text box that is part of the filter form and asks
 * the API for matching keys while you type (at most 20, newest first). Only an exact key filters.
 */
export function SetPicker({ kind, name, label, value, project }: { kind: "group" | "release"; name: string; label: string; value?: string; project?: string }) {
  const [text, setText] = useState(value ?? "");
  const [options, setOptions] = useState<string[]>([]);
  const list = useId();
  useEffect(() => {
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      const q = new URLSearchParams({ kind, limit: "20" });
      if (text.trim()) q.set("q", text.trim());
      if (project) q.set("project", project);
      try {
        const r = await fetch(`/api/app/v1/groups?${q}`, { signal: ctrl.signal, cache: "no-store" });
        if (!r.ok) return;
        const body = (await r.json()) as { groups: { key: string }[] };
        setOptions([...new Set(body.groups.map((g) => g.key))]);
      } catch {
        // aborted or offline: keep the last options
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [text, kind, project]);
  return (
    <label className="grid gap-0.5 text-[12px] text-ink-3">
      {label}
      <input
        name={name}
        list={list}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="Any · type to search"
        maxLength={300}
        autoComplete="off"
        className="min-h-8 w-56 max-w-full rounded-[7px] bg-surface px-2 text-[13px] text-ink shadow-[inset_0_0_0_1px_var(--color-line)] placeholder:text-ink-3 pointer-coarse:min-h-11"
      />
      <datalist id={list}>
        {options.map((o) => (
          <option key={o} value={o} />
        ))}
      </datalist>
    </label>
  );
}
