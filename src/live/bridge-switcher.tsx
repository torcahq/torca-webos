"use client";

/**
 * The Bridge in the top bar. One Bridge: a click opens its side panel. Several: a menu with each one's state; choosing one
 * narrows every screen to it. The choice is kept on the server (src/app/bridge-choice.ts), so it holds on every page.
 */
import Link from "next/link";
import { useEffect, useRef, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";

import type { BridgeChoice } from "@/db/bridge-choices";

import { PeekLink } from "./peek";

const DOT = { live: "bg-good", offline: "bg-wrong", waiting: "bg-waiting" } as const;
const top = "inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded-[7px] px-2 text-[13.5px] whitespace-nowrap hover:bg-sunken pointer-coarse:min-h-11";
const rowCls = "grid min-h-9 w-full grid-cols-[0.5rem_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13px] outline-none pointer-coarse:min-h-11 hover:bg-sunken focus-visible:bg-sunken disabled:cursor-wait";

export function BridgeSwitcher({
  current,
  items,
  after,
  choose,
  panel = true,
}: {
  /** the chosen Bridge's id; undefined = all */
  current?: string;
  items: BridgeChoice[];
  /** where a choice leads: this page's list, without an open record or a queue that the other Bridge may not have */
  after: string;
  choose: (id: string | null, to: string) => Promise<void>;
  /** this page mounts the side panel; without it a Bridge opens as its own page */
  panel?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [busy, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[data-row][aria-pressed="true"]')?.focus();
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const label = (dot: string, text: ReactNode) => (
    <>
      <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
      {/* a narrow bar keeps only the dot, so the queue filter has room */}
      <span className="hidden truncate @[520px]/top:inline">{text}</span>
    </>
  );
  const named = (b: BridgeChoice) => label(DOT[b.state], <>Bridge <span className="font-medium">{b.name}</span></>);
  const details = (b: BridgeChoice, className: string, children: ReactNode) =>
    panel ? (
      <PeekLink kind="bridge" id={b.id} className={className} title={`Bridge ${b.name}: ${b.note}`} label={`Bridge ${b.name}, ${b.note}: open`}>
        {children}
      </PeekLink>
    ) : (
      <Link href={`/settings/bridges/${b.id}`} className={className} title={`Bridge ${b.name}: ${b.note}`} aria-label={`Bridge ${b.name}, ${b.note}: open`}>
        {children}
      </Link>
    );

  if (items.length === 0)
    return (
      <Link href="/settings/bridges" className={top} title="Add a Bridge" aria-label="No Bridge yet: add one">
        {label("bg-line", "No Bridge yet")}
      </Link>
    );
  if (items.length === 1) return details(items[0], top, named(items[0]));

  const chosen = items.find((b) => b.id === current);
  const worst = items.some((b) => b.state === "offline") ? "offline" : items.some((b) => b.state === "live") ? "live" : "waiting";
  const offline = items.filter((b) => b.state === "offline").length;
  const pick = (id: string | null) =>
    start(async () => {
      await choose(id, after);
      setOpen(false);
    });
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      setOpen(false);
      box.current?.querySelector("button")?.focus();
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const els = Array.from(box.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);
    if (!open || !els.length) return;
    e.preventDefault();
    const i = els.indexOf(document.activeElement as HTMLElement);
    els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
  };
  const row = (id: string | null, name: string, dot: string, note: string) => {
    const on = (chosen?.id ?? null) === id;
    return (
      <li key={id ?? "all"}>
        <button type="button" data-row aria-pressed={on} disabled={busy} onClick={() => pick(id)} className={`${rowCls} ${on ? "font-semibold text-accent" : "text-ink"}`}>
          <span className={`size-2 rounded-full ${dot}`} aria-hidden />
          <span className="truncate" title={name}>{name}</span>
          <span className="num text-[12px] font-normal text-ink-3">{note}</span>
        </button>
      </li>
    );
  };
  return (
    <div ref={box} className="min-w-0 @[520px]/top:relative" onKeyDown={onKey}>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${top} max-w-full`} title="Choose a Bridge" aria-label={chosen ? `Bridge ${chosen.name}, ${chosen.note}: choose a Bridge` : `All ${items.length} Bridges${offline ? `, ${offline} offline` : ""}: choose a Bridge`}>
        {chosen ? named(chosen) : label(DOT[worst], `${items.length} Bridges${offline ? ` · ${offline} offline` : ""}`)}
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" className="shrink-0 text-ink-3" aria-hidden>
          <path d="m3 4.5 3 3 3-3" />
        </svg>
      </button>
      {/* on a narrow bar the menu spans the bar, not the button */}
      {open && (
        <div role="dialog" aria-label="Bridges" className="absolute inset-x-3 top-full z-30 mt-1 rounded-[10px] @[520px]/top:right-auto @[520px]/top:left-0 @[520px]/top:w-[22rem] bg-surface p-1.5 shadow-[0_8px_24px_rgba(16,24,40,0.12),0_0_0_1px_var(--color-line)]">
          <ul className="max-h-[60vh] overflow-auto p-1">
            {row(null, "All Bridges", DOT[worst], `${items.length} Bridges`)}
            {items.map((b) => row(b.id, b.name, DOT[b.state], b.note))}
          </ul>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 border-t border-rule px-2.5 pt-1 text-[12.5px]" onClick={() => setOpen(false)}>
            {chosen && details(chosen, "inline-flex min-h-8 items-center text-accent hover:underline pointer-coarse:min-h-11", "Details")}
            <Link href="/settings/bridges" className="inline-flex min-h-8 items-center text-accent hover:underline pointer-coarse:min-h-11">
              Manage Bridges
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
