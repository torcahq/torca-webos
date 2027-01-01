"use client";

/**
 * Queue filter in the top bar: one button, a searchable list of queues. Each row is a plain link (?queue=…), so the choice
 * lives in the URL and the server renders the filtered page. (The `project` query still works on every address; Tickets
 * shows it as a repository filter.)
 */
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";

export type QueueChoice = { name: string; running: number; ready: number; held: number; paused: boolean };

export function QueueSwitcher({
  current,
  items,
  hrefFor,
  disabled,
}: {
  current?: string;
  items: QueueChoice[];
  /** link for a queue (`__all` = all queues); keeps the page's own query values */
  hrefFor: Record<string, string> & { __all: string };
  /** why this page is not per queue; the button then only shows the reason */
  disabled?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    input.current?.focus();
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? items.filter((i) => i.name.toLowerCase().includes(needle)) : items;
  }, [q, items]);

  const label = current ?? "All queues";

  if (disabled)
    return (
      <span className="inline-flex min-h-8 min-w-0 items-center gap-1.5 truncate rounded-[7px] px-2 text-[13.5px] whitespace-nowrap text-ink-3" title={disabled}>
        <span className="truncate">{label}</span>
        <span className="hidden text-[12px] @[860px]/top:inline">· {disabled}</span>
      </span>
    );

  // Arrow keys move between the search box and the rows; Esc closes and returns focus to the button.
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      (box.current?.querySelector("button") as HTMLButtonElement | null)?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const els = [input.current, ...Array.from(box.current?.querySelectorAll<HTMLAnchorElement>("[data-row]") ?? [])].filter(Boolean) as HTMLElement[];
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
  };

  const row = (href: string, name: string, on: boolean, facts: React.ReactNode, key: string) => (
    <li key={key}>
      <Link
        data-row
        href={href}
        onClick={() => setOpen(false)}
        aria-current={on ? "page" : undefined}
        className={`grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[7px] px-2.5 text-[13px] outline-none pointer-coarse:min-h-11 focus-visible:bg-sunken hover:bg-sunken ${on ? "font-semibold text-accent" : "text-ink"}`}
      >
        <span className="truncate" title={name}>
          {name}
        </span>
        <span className="num text-[12px] font-normal text-ink-3">{facts}</span>
      </Link>
    </li>
  );

  const facts = (i: QueueChoice) => [i.paused ? "paused" : null, `${i.running} running`, `${i.ready} ready`, i.held ? `${i.held} held` : null].filter(Boolean).join(" · ");

  return (
    <div ref={box} className="relative min-w-0" onKeyDown={onKey}>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="inline-flex min-h-8 max-w-full min-w-0 items-center gap-1.5 rounded-[7px] px-2 text-[13.5px] font-medium whitespace-nowrap hover:bg-sunken"
        title="Choose a queue"
      >
        <span className="truncate">{label}</span>
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0 text-ink-3" aria-hidden>
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      {open && (
        <div role="dialog" aria-label="Queues" className="absolute top-full left-0 z-30 mt-1 w-[24rem] max-w-[calc(100vw-1.5rem)] rounded-[10px] bg-surface p-1.5 shadow-[0_8px_24px_rgba(16,24,40,0.12),0_0_0_1px_var(--color-line)]">
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${items.length} queues`}
            aria-controls={listId}
            className="mb-1.5 min-h-8 w-full rounded-[7px] bg-sunken px-2.5 text-[13px] outline-none placeholder:text-ink-3 focus:shadow-[inset_0_0_0_1px_var(--color-accent)] pointer-coarse:min-h-11"
          />
          <ul id={listId} className="max-h-[60vh] overflow-auto">
            {!q && row(hrefFor.__all, "All queues", !current, `${items.length} queues`, "__all")}
            {shown.map((i) => row(hrefFor[i.name], i.name, i.name === current, facts(i), i.name))}
            {shown.length === 0 && <li className="px-2.5 py-2 text-[13px] text-ink-3">No queue matches “{q}”.</li>}
          </ul>
          <p className="border-t border-rule px-2.5 pt-1.5 text-[12px] text-ink-3">Queues with running work first.</p>
        </div>
      )}
    </div>
  );
}
