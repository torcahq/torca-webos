"use client";

/**
 * Held (`/tickets?state=held`): every held ticket, with filters in the URL, a selection across pages and one Approve for it.
 * Pure: the live page (src/live/held-live.tsx) and the stories hand it plain data; the selection and the result of an
 * approval come in through `sel` and `bulk`, so every state can be shown without a server.
 */
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";

import { Card, Empty } from "@/ui/kit";
import { TicketHead, TicketRow, type TicketSlot } from "@/ui/rows";
import { CommandCopy } from "@/live/command-copy";
import { word } from "@/live/format";
import { approveLabel, keyOf, outcomeLine, shownState, type Outcome, type Selection, type Skip } from "@/live/held-rules";
import { PageNav } from "@/live/page-nav";
import { PeekLink } from "@/live/peek";
import { COMMANDS } from "@/live/queues-map";

export type HeldItem = { bridgeId: string; bridge: string | null; id: number; title: string; project: string; queue: string | null; group: string | null; release: string | null; updatedAt: string; digest: string | null; /** why its Bridge takes no approval, when others do */ why?: string | null };
export type HeldFilters = { project?: string; queue?: string; group?: string; release?: string; q?: string };
export type HeldData = {
  rows: HeldItem[];
  total: number;
  page: number;
  pages: number;
  size: number;
  filters: HeldFilters;
  values: { queues: string[]; groups: string[]; releases: string[] };
  /** the caller may approve here; else the line why not (the command stays) */
  can: { kind: "yes" } | { kind: "no"; line: string };
  now: string;
  /**
   * The list inside another page (a queue's Held tab): no filters, its own page parameters, its own empty line. The
   * rows, the selection and Approve n stay those of /held.
   */
  scope?: { pageParam: string; sizeParam: string; empty: string };
};

export type BulkView =
  | { phase: "idle" }
  | { phase: "asking" }
  | { phase: "error"; text: string }
  | { phase: "asked"; selected: number; outcome: Outcome; titles: Record<string, string>; undo: "can" | "busy" | "no"; command: string }
  | { phase: "undone"; text: string; started: Skip[]; titles: Record<string, string> };

const box = "min-h-8 max-w-56 rounded-[7px] bg-surface px-2 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line)] pointer-coarse:min-h-11";
const btn = "inline-flex min-h-8 items-center justify-center rounded-[7px] bg-surface px-3 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken disabled:cursor-not-allowed disabled:text-ink-3 pointer-coarse:min-h-11";
const primary = "inline-flex min-h-8 items-center justify-center rounded-[7px] bg-ink px-3 text-[13px] font-semibold text-white hover:bg-[#22324a] disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-3 pointer-coarse:min-h-11";
const chip = "inline-flex min-h-6 items-center gap-1.5 rounded-full bg-accent-bg px-2.5 text-[12.5px] font-medium text-accent hover:underline pointer-coarse:min-h-11";
const LABELS = { queue: "Queue", group: "Group", release: "Release", q: "Search" } as const;

export function heldHref(f: HeldFilters, more: Record<string, string | undefined> = {}) {
  const q = new URLSearchParams([["state", "held"], ...Object.entries({ ...f, ...more }).filter((e): e is [string, string] => Boolean(e[1]))]);
  return `/tickets?${q}`;
}

function Filters({ f, values }: { f: HeldFilters; values: HeldData["values"] }) {
  const active = (["queue", "group", "release", "q"] as const).filter((k) => f[k]);
  const sel = (name: "queue" | "group" | "release", list: string[]) =>
    list.length > 0 || f[name] ? (
      <label className="grid gap-0.5 text-[12px] text-ink-3">
        {LABELS[name]}
        <select name={name} defaultValue={f[name] ?? ""} className={box}>
          <option value="">Any</option>
          {[...new Set([...(f[name] ? [f[name]!] : []), ...list])].map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  return (
    <div className="grid gap-2">
      {/* a plain GET form: the URL is the state, and applying goes back to page 1 */}
      <form method="get" action="/tickets" className="flex flex-wrap items-end gap-x-3 gap-y-2">
        <input type="hidden" name="state" value="held" />
        {f.project && <input type="hidden" name="project" value={f.project} />}
        <label className="grid gap-0.5 text-[12px] text-ink-3">
          Search
          <input type="search" name="q" defaultValue={f.q ?? ""} placeholder="#id, title, key" className={`${box} w-52`} />
        </label>
        {sel("queue", values.queues)}
        {sel("group", values.groups)}
        {sel("release", values.releases)}
        <button type="submit" className={btn}>
          Apply filters
        </button>
      </form>
      {active.length > 0 && (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Active filters">
          {active.map((k) => (
            <Link key={k} href={heldHref({ ...f, [k]: undefined })} className={chip} aria-label={`Remove filter ${LABELS[k]}: ${f[k]}`}>
              <span className="max-w-64 truncate" title={f[k]}>
                {LABELS[k]}: {f[k]}
              </span>
              <span aria-hidden>×</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

/** The header checkbox: all, some (mixed) or none of this page's selectable rows. */
function ShownBox({ state, disabled, onChange }: { state: "all" | "some" | "none"; disabled: boolean; onChange: (on: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = state === "some";
  }, [state]);
  return (
    <label className="inline-flex min-h-8 items-center gap-2 text-[13px] font-medium pointer-coarse:min-h-11">
      <input ref={ref} type="checkbox" className="size-4 pointer-coarse:size-6" checked={state === "all"} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      Select all shown
    </label>
  );
}

/** The slots no held ticket has a value for: it is not on a machine, has no run time or cost. */
const HELD_HIDE: TicketSlot[] = ["machine", "runTime", "cost"];

function SkipList({ skipped, titles }: { skipped: Skip[]; titles: Record<string, string> }) {
  if (!skipped.length) return null;
  return (
    <ul className="mt-1.5 max-h-48 overflow-auto text-[12.5px]">
      {skipped.map((s) => (
        <li key={`${s.bridge_id}/${s.id}`} className="flex min-h-6 gap-2">
          <PeekLink kind="ticket" id={s.id} className="num inline-flex min-h-6 shrink-0 items-center text-accent hover:underline pointer-coarse:min-h-11">
            #{s.id}
          </PeekLink>
          <span className="min-w-0 self-center text-ink-2" title={titles[`${s.bridge_id}/${s.id}`]}>
            {s.reason}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The result of an approval, as one toast: one action, however many requests it took. */
export function BulkToast({ b, onUndo, onClose }: { b: BulkView; onUndo?: () => void; onClose?: () => void }) {
  if (b.phase === "idle") return null;
  const frame = (tone: string, body: ReactNode) => (
    <div role="status" className={`w-full max-w-[34rem] rounded-[9px] bg-surface px-3 py-2.5 text-[13px] shadow-[0_0_0_1px_var(--color-line),0_8px_24px_rgba(16,24,40,0.12)] ${tone}`}>
      {body}
    </div>
  );
  const close = onClose && (
    <button type="button" onClick={onClose} className="ml-auto inline-flex size-8 items-center justify-center rounded-[7px] text-ink-2 hover:bg-sunken pointer-coarse:size-11" aria-label="Close">
      ×
    </button>
  );
  if (b.phase === "asking") return frame("", "Asking…");
  if (b.phase === "error") return frame("", <div className="flex items-start gap-2"><p className="text-wrong">{b.text}</p>{close}</div>);
  if (b.phase === "undone")
    return frame(
      "",
      <>
        <div className="flex items-start gap-2">
          <p>{b.text}</p>
          {close}
        </div>
        <SkipList skipped={b.started} titles={b.titles} />
      </>,
    );
  const o = b.outcome;
  return frame(
    "",
    <>
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 font-medium">{outcomeLine(o, b.selected)}</p>
        <span className="ml-auto flex items-center gap-1.5">
          {b.undo !== "no" && (
            <button type="button" className={btn} onClick={onUndo} disabled={b.undo === "busy"}>
              Undo
            </button>
          )}
          {o.finished && close}
        </span>
      </div>
      {!o.finished && <p className="mt-1 text-[12.5px] text-ink-small">Approve starts agents. Undo within 5 s sends nothing; later it holds what has not started.</p>}
      {o.finished && o.skipped.length > 0 && <p className="mt-1.5 text-[12.5px] font-medium">Skipped:</p>}
      {o.finished && <SkipList skipped={o.skipped} titles={b.titles} />}
      <div className="mt-2">
        <CommandCopy label="The same with torca" cmd={b.command} />
      </div>
    </>,
  );
}

export function HeldView({ d, sel, onToggle, onShown, onClear, onApprove, bulk, onUndo, onCloseBulk }: { d: HeldData; sel: Selection; onToggle: (r: HeldItem, on: boolean) => void; onShown: (on: boolean) => void; onClear: () => void; onApprove: () => void; bulk: BulkView; onUndo?: () => void; onCloseBulk?: () => void }) {
  const f = d.filters;
  const filtered = Boolean(f.queue || f.group || f.release || f.q);
  const label = approveLabel(sel, d.rows);
  const state = shownState(sel, d.rows);
  const yes = d.can.kind === "yes";
  const cmd = d.rows[0] ? COMMANDS.approve(d.rows[0].id) : null;
  const empty = d.total === 0;
  const scope = d.scope;
  return (
    <div className="grid gap-4">
      {!scope && !(empty && !filtered && !f.project) && <Filters f={f} values={d.values} />}
      <Card
        title="Held"
        count={d.total}
        meta="waiting for approval · newest change first"
        flush
        foot={!empty ? <PageNav page={d.page} pages={d.pages} size={d.size} sizes={[10, 25, 50]} total={d.total} noun="tickets" pageParam={scope?.pageParam} sizeParam={scope?.sizeParam} /> : undefined}
      >
        {empty ? (
          <div className="p-4">
            {scope ? (
              <Empty title={scope.empty}>Tickets wait here when torca holds them for a person&apos;s approval.</Empty>
            ) : filtered ? (
              <Empty title="No held ticket matches the filters." action={<Link href={heldHref({ project: f.project })} className={btn}>Clear filters</Link>}>
                {label.n ? `${label.n} selected ticket${label.n === 1 ? " stays" : "s stay"} selected.` : "Other filters may find some."}
              </Empty>
            ) : (
              <Empty title="Nothing is held." action={<Link href={f.project ? `/?project=${encodeURIComponent(f.project)}` : "/"} className={btn}>Open Live</Link>}>
                Tickets wait here when torca holds them for a person&apos;s approval.
              </Empty>
            )}
          </div>
        ) : (
          <>
            <div className="flex min-h-11 items-center gap-3 border-b border-rule px-4">
              <ShownBox state={state} disabled={!yes || !d.rows.some((r) => r.digest)} onChange={onShown} />
              <span className="text-[12.5px] text-ink-3">this page only</span>
            </div>
            <div className="@container">
              <TicketHead hide={HELD_HIDE} lead />
              <div className="divide-y divide-rule">
                {d.rows.map((t) => {
                  const k = keyOf(t);
                  const on = Boolean(sel[k]);
                  return (
                    <TicketRow
                      key={k}
                      t={{ id: t.id, bridge: t.bridge, title: t.title, queue: t.queue, repository: t.project, state: word("held"), reason: t.digest ? null : t.why ? "cannot be approved here" : "text not shown here" }}
                      hide={HELD_HIDE}
                      lead={
                        <label className="inline-flex size-10 shrink-0 cursor-pointer items-center justify-center pointer-coarse:size-11" title={t.digest ? undefined : t.why ?? "Its text has not been shown here, so it cannot be approved here."}>
                          <input type="checkbox" className="size-4 pointer-coarse:size-6" checked={on} disabled={!yes || !t.digest} onChange={(e) => onToggle(t, e.target.checked)} aria-label={`Select #${t.id} ${t.title}`} />
                        </label>
                      }
                    />
                  );
                })}
              </div>
            </div>
          </>
        )}
      </Card>
      {/* the bar stays in view; Approve n at its right end */}
      <div className="sticky bottom-0 z-10 -mx-1 grid grid-cols-[minmax(0,1fr)] gap-2 bg-canvas/95 px-1 pt-2 pb-3 backdrop-blur">
        <BulkToast b={bulk} onUndo={onUndo} onClose={onCloseBulk} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-[9px] bg-surface px-3 py-2 shadow-[0_0_0_1px_var(--color-line)]">
          {yes ? (
            <>
              <span className="text-[13px]">
                <span className="num font-semibold">{label.n}</span> selected{label.note ? ` · ${label.note}` : ""}
              </span>
              {label.n > 0 && (
                <button type="button" className={btn} onClick={onClear}>
                  Clear selection
                </button>
              )}
            </>
          ) : (
            <span className="grid min-w-0 gap-1 text-[12.5px] text-ink-small">
              {d.can.kind === "no" && d.can.line}
              {cmd && <CommandCopy label="Approve with torca" cmd={cmd} />}
            </span>
          )}
          <button type="button" className={`${primary} ml-auto`} disabled={!yes || label.n === 0 || bulk.phase === "asking"} onClick={onApprove}>
            {label.text}
          </button>
        </div>
      </div>
    </div>
  );
}
