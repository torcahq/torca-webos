/**
 * The shared record layouts (docs/ui-rules.md, "One row per record"): `TicketRow` for every list of tickets,
 * `MachineRow` for every list of machines, `SlotTiles` wherever the slots of a machine are drawn.
 *
 * Slots are fixed and in a fixed order. A list may hide a slot that is the same for all its rows (`hide`), never
 * reorder. An empty value keeps its place and shows a dash. Wide container: one line in a grid, with a head. Narrow:
 * the same slots stacked in the same order, each with its label. Long text is clamped, the full text on hover.
 * A click anywhere on the row opens the record in the side panel (a PeekLink stretched over the row); the key is the
 * only other link, and opens the same panel.
 */
import type { CSSProperties, ReactNode } from "react";

import { When } from "./kit";
import { PeekLink } from "@/live/peek";
import { hiddenSlots, MACHINE_SLOTS, TICKET_SLOTS, visible, type MachineSlot, type TicketRowData, type TicketSlot } from "@/live/row-map";

import { StatusBadge } from "./status";
import { phaseTone } from "./phases";

/* ---------- tickets ---------- */

export { TICKET_SLOTS, MACHINE_SLOTS, type TicketSlot, type MachineSlot, type TicketRowData };

/** Label of each slot: the head of a wide list and the label of a narrow row. "Repository" is what the Bridge sends as `project`. */
export const TICKET_LABELS: Record<TicketSlot, string> = { key: "Ticket", title: "Title", queue: "Queue", repository: "Repository", state: "State", machine: "Machine", runTime: "Run time", cost: "Cost", reason: "Why it waits", changed: "Changed" };

/** Track of each slot in the wide grid. */
const TICKET_TRACKS: Record<TicketSlot, string> = {
  key: "3.75rem",
  title: "minmax(10rem,3fr)",
  queue: "minmax(0,6rem)",
  repository: "minmax(0,8rem)",
  state: "minmax(8rem,13rem)",
  machine: "minmax(0,6.5rem)",
  runTime: "5rem",
  cost: "4rem",
  reason: "minmax(7rem,1.5fr)",
  changed: "5.5rem",
};

type Wide = "sm" | "md" | "lg";
/** Container width from which a list is a table: the more slots it shows, the wider it needs. Full class strings, so Tailwind sees them. */
const TICKET_WIDE = {
  sm: { grid: "@[560px]:grid-cols-(--cols) @[560px]:items-center", show: "@[560px]:contents", head: "@[560px]:grid @[560px]:grid-cols-(--cols)", hide: "@[560px]:hidden", fixed: "@[560px]:h-(--h-wide)", auto: "@[560px]:col-start-auto" },
  md: { grid: "@[820px]:grid-cols-(--cols) @[820px]:items-center", show: "@[820px]:contents", head: "@[820px]:grid @[820px]:grid-cols-(--cols)", hide: "@[820px]:hidden", fixed: "@[820px]:h-(--h-wide)", auto: "@[820px]:col-start-auto" },
  lg: { grid: "@[1060px]:grid-cols-(--cols) @[1060px]:items-center", show: "@[1060px]:contents", head: "@[1060px]:grid @[1060px]:grid-cols-(--cols)", hide: "@[1060px]:hidden", fixed: "@[1060px]:h-(--h-wide)", auto: "@[1060px]:col-start-auto" },
} as const;

const shown = (hide?: TicketSlot[]) => visible(TICKET_SLOTS, hide);
const wideOf = (hide?: TicketSlot[]): Wide => {
  const n = shown(hide).length;
  return n <= 4 ? "sm" : n <= 7 ? "md" : "lg";
};
const colsOf = (hide: TicketSlot[] | undefined, lead: boolean, actions: string | false) =>
  `${lead ? "2.5rem " : ""}${shown(hide).map((s) => TICKET_TRACKS[s]).join(" ")}${actions === false ? "" : ` ${actions}`}`;

const cell = "block min-w-0 truncate";
const dash = <span className="text-ink-3">—</span>;

/** The head of a wide list of tickets: the same slots, the same order, hidden when narrow. */
export function TicketHead({ hide: hideIn, show, lead = false, actions = false }: { hide?: TicketSlot[]; /** optional slots to show: `changed` */ show?: TicketSlot[]; lead?: boolean; actions?: string | false }) {
  const hide = hiddenSlots(hideIn, show);
  const w = TICKET_WIDE[wideOf(hide)];
  return (
    <div style={{ "--cols": colsOf(hide, lead, actions) } as CSSProperties} className={`hidden gap-x-3 border-y border-rule bg-sunken px-4 py-2 text-[12px] font-medium text-ink-3 ${w.head}`} aria-hidden="true">
      {lead && <span />}
      {shown(hide).map((s) => (
        <span key={s}>{TICKET_LABELS[s]}</span>
      ))}
      {actions !== false && <span />}
    </div>
  );
}

/**
 * One ticket. `lead`: a checkbox in front (its own slot, before the key). `actions`: the ActionBar or buttons, at the
 * right end. `fixed`: wide and narrow heights (CSS lengths) for lists that pad a short last page.
 */
export function TicketRow({
  t,
  hide: hideIn,
  show,
  now,
  lead,
  actions,
  actionsWidth = "6rem",
  fixed,
  note,
}: {
  t: TicketRowData;
  hide?: TicketSlot[];
  /** optional slots to show: `changed` */
  show?: TicketSlot[];
  /** the reader's clock (ISO), for the `changed` slot */
  now?: string;
  lead?: ReactNode;
  actions?: ReactNode;
  actionsWidth?: string;
  fixed?: { narrow: string; wide: string };
  /** a line under the row, in both layouts (why it cannot be selected) */
  note?: ReactNode;
}) {
  const hide = hiddenSlots(hideIn, show);
  const w = TICKET_WIDE[wideOf(hide)];
  const has = (s: TicketSlot) => !hide?.includes(s);
  const two = lead !== undefined;
  const style = { "--cols": colsOf(hide, two, actions === undefined ? false : actionsWidth), "--ncols": two ? "2.5rem 3.75rem minmax(0,1fr)" : "3.75rem minmax(0,1fr)", "--c2": two ? 3 : 2, ...(fixed ? { "--h-narrow": fixed.narrow, "--h-wide": fixed.wide } : {}) } as CSSProperties;
  const text = (s: Exclude<TicketSlot, "key" | "title" | "state">, v: string | null | undefined, extra = "") =>
    has(s) && (
      <span className={`flex min-w-0 gap-1.5 ${w.show} ${extra}`}>
        <span className={`shrink-0 text-ink-3 ${w.hide}`}>{TICKET_LABELS[s]}</span>
        <span className={`${cell} text-ink-2`} title={v ?? undefined}>
          {v || dash}
        </span>
      </span>
    );
  return (
    <div
      style={style}
      className={`relative grid min-h-11 grid-cols-(--ncols) content-center gap-x-3 gap-y-1 px-4 py-2 text-[13px] hover:bg-sunken has-[[aria-current=true]]:bg-accent-bg ${w.grid} ${fixed ? `h-(--h-narrow) overflow-hidden ${w.fixed}` : ""}`}
    >
      {lead !== undefined && <div className="relative z-10 flex items-center">{lead}</div>}
      <PeekLink kind="ticket" id={t.id} title={t.bridge ? `#${t.id} · Bridge ${t.bridge}` : `#${t.id}`} className="num relative z-10 inline-flex min-h-6 min-w-0 items-center font-semibold text-accent hover:underline pointer-coarse:min-h-11">
        #{t.id}
      </PeekLink>
      <PeekLink
        kind="ticket"
        id={t.id}
        title={t.title ?? undefined}
        className="block min-w-0 truncate font-medium after:absolute after:inset-0 hover:text-accent focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent aria-[current=true]:text-accent"
      >
        {t.title || "—"}
      </PeekLink>
      {/* wide: the remaining slots are grid cells of the row; narrow: one wrapped line under the title, same order */}
      <div className={`col-start-(--c2) flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px] ${w.show}`}>
        {text("queue", t.queue)}
        {text("repository", t.repository)}
        {has("state") && (
          <span className={`flex min-w-0 items-center ${w.show}`}>
            {t.state ? (
              // one element: on a wide list the slot is a grid cell, and a second one would move every later slot
              <span className="flex min-w-0 items-center">
                <StatusBadge word={t.state.replace(/_/g, " ")} />
                {/* the pull request's state: plain text beside the state, no colour of its own */}
                {t.pr && (
                  <span className="ml-1.5 min-w-0 truncate text-ink-2" title={`Pull request ${t.pr}`}>
                    PR {t.pr}
                  </span>
                )}
              </span>
            ) : (
              <span className="inline-flex h-6 items-center gap-1.5 text-ink-3">
                <span className={w.hide}>{TICKET_LABELS.state}</span>—
              </span>
            )}
          </span>
        )}
        {text("machine", t.machine)}
        {text("runTime", t.runTime, "num")}
        {text("cost", t.cost, "num")}
        {text("reason", t.reason)}
        {has("changed") && (
          <span className={`flex min-w-0 gap-1.5 ${w.show}`}>
            <span className={`shrink-0 text-ink-3 ${w.hide}`}>{TICKET_LABELS.changed}</span>
            <span className={`${cell} num text-ink-2`}>{t.changed ? <When iso={t.changed} now={now ?? new Date().toISOString()} /> : dash}</span>
          </span>
        )}
      </div>
      {actions !== undefined && <div className={`relative z-10 col-start-(--c2) flex justify-end gap-1.5 ${w.auto}`}>{actions}</div>}
      {note && <div className="col-span-full text-[12.5px] text-ink-small">{note}</div>}
    </div>
  );
}

/** A list of tickets: its head, then one `TicketRow` per ticket in the order given. */
export function TicketList({ rows, hide, lead, actions, actionsWidth, fixed, empty }: { rows: TicketRowData[]; hide?: TicketSlot[]; lead?: (t: TicketRowData) => ReactNode; actions?: (t: TicketRowData) => ReactNode; actionsWidth?: string; fixed?: { narrow: string; wide: string }; empty?: ReactNode }) {
  if (!rows.length) return <>{empty}</>;
  return (
    <div>
      <TicketHead hide={hide} lead={lead !== undefined} actions={actions ? (actionsWidth ?? "6rem") : false} />
      <div className="divide-y divide-rule">
        {rows.map((t) => (
          <TicketRow key={`${t.bridge ?? ""}/${t.id}`} t={t} hide={hide} lead={lead?.(t)} actions={actions?.(t)} actionsWidth={actionsWidth} fixed={fixed} />
        ))}
      </div>
    </div>
  );
}

/* ---------- machines ---------- */

const MACHINE_LABELS: Record<MachineSlot, string> = { name: "Machine", state: "State", slots: "Slots", cpu: "CPU", memory: "Memory", torca: "torca", agents: "Agents", lastReport: "Last report" };
const MACHINE_TRACKS: Record<MachineSlot, string> = { name: "minmax(8rem,1.6fr)", state: "8rem", slots: "minmax(6.5rem,1fr)", cpu: "3.5rem", memory: "minmax(4.5rem,0.7fr)", torca: "4rem", agents: "minmax(8.5rem,1.8fr)", lastReport: "minmax(7rem,1fr)" };

export type MachineRowData = {
  name: string;
  /** the id of its side panel (`?open=host-<id>`) */
  peek: string;
  state: string;
  /** "2 of 4 (16 at most)" */
  slots?: string | null;
  cpu?: string | null;
  memory?: string | null;
  /** the torca version it runs */
  torca?: string | null;
  /** the agent runners it has with their CLI versions, in words */
  agents?: string | null;
  lastReport?: string | null;
  /** why it takes no work, on hover of the state */
  why?: string | null;
  /** the worker's own page, when the list links there */
  href?: string;
};

const MACHINE_WIDE = {
  grid: "@[1016px]:grid-cols-(--cols) @[1016px]:items-center",
  show: "@[1016px]:contents",
  head: "@[1016px]:grid @[1016px]:grid-cols-(--cols)",
  hide: "@[1016px]:hidden",
} as const;
const mShown = (hide?: MachineSlot[]) => visible(MACHINE_SLOTS, hide);
const mCols = (hide: MachineSlot[] | undefined, actions: string | false) => `${mShown(hide).map((s) => MACHINE_TRACKS[s]).join(" ")}${actions === false ? "" : ` ${actions}`}`;

export function MachineHead({ hide, actions = false }: { hide?: MachineSlot[]; actions?: string | false }) {
  return (
    <div style={{ "--cols": mCols(hide, actions) } as CSSProperties} className={`hidden gap-x-3 border-y border-rule bg-sunken px-4 py-2 text-[12px] font-medium text-ink-3 ${MACHINE_WIDE.head}`} aria-hidden="true">
      {mShown(hide).map((s) => (
        <span key={s}>{MACHINE_LABELS[s]}</span>
      ))}
      {actions !== false && <span />}
    </div>
  );
}

export function MachineRow({ m, hide, actions, actionsWidth = "6rem" }: { m: MachineRowData; hide?: MachineSlot[]; actions?: ReactNode; actionsWidth?: string }) {
  const has = (s: MachineSlot) => !hide?.includes(s);
  const text = (s: Exclude<MachineSlot, "name" | "state">, v: string | null | undefined, num = true) =>
    has(s) && (
      <span className={`flex min-w-0 gap-1.5 ${MACHINE_WIDE.show}`}>
        <span className={`shrink-0 text-ink-3 ${MACHINE_WIDE.hide}`}>{MACHINE_LABELS[s]}</span>
        <span className={`${cell} text-ink-2 ${num ? "num" : ""}`} title={v ?? undefined}>
          {v || dash}
        </span>
      </span>
    );
  return (
    <div style={{ "--cols": mCols(hide, actions === undefined ? false : actionsWidth) } as CSSProperties} className={`relative grid min-h-11 grid-cols-1 content-center gap-x-3 gap-y-1 px-4 py-2 text-[13px] hover:bg-sunken has-[[aria-current=true]]:bg-accent-bg ${MACHINE_WIDE.grid}`}>
      {has("name") && (
        <PeekLink kind="host" id={m.peek} title={m.name} className="block min-w-0 truncate font-medium after:absolute after:inset-0 hover:text-accent focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent aria-[current=true]:text-accent">
          {m.name}
        </PeekLink>
      )}
      <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px] ${MACHINE_WIDE.show}`}>
        {has("state") && (
          <span className={`flex min-w-0 items-center ${MACHINE_WIDE.show}`} title={m.why ?? undefined}>
            <StatusBadge word={m.state} />
          </span>
        )}
        {text("slots", m.slots)}
        {text("cpu", m.cpu)}
        {text("memory", m.memory)}
        {text("torca", m.torca)}
        {text("agents", m.agents, false)}
        {text("lastReport", m.lastReport)}
      </div>
      {actions !== undefined && <div className="relative z-10 flex justify-end gap-1.5">{actions}</div>}
    </div>
  );
}

/* ---------- slots ---------- */

/** One busy slot: a ticket's run, or a run without a ticket (a merge test). `usualS`: what runs of its project usually take, when known. */
export type SlotRun = { id: number | null; jobKey: string; /** "#126", or what the run is */ name: string; title: string | null; project: string | null; stage: string; startedAt: string | null; usualS: number | null };

const tile = "grid h-[6.75rem] min-w-0 content-start gap-0.5 rounded-[8px] px-2.5 py-2 text-[12.5px]";
/** A busy slot in the colour of its phase, always the same five lines: key and phase · title · repository · time · how far it is of the usual time. */
function BusySlot({ r, nowMs }: { r: SlotRun; nowMs: number }) {
  const s = r.startedAt ? Math.max(0, Math.round((nowMs - Date.parse(r.startedAt)) / 1000)) : null;
  const time = s === null ? "—" : r.usualS ? `${Math.floor(s / 60)} of ~${Math.max(1, Math.round(r.usualS / 60))} min` : `${Math.floor(s / 60)} min`;
  const full = `${r.name} ${r.title ?? ""} · ${r.project ?? "no repository"} · ${r.stage} · ${time}${r.usualS ? " (what this repository's runs usually take)" : ""}`;
  const tone = phaseTone(r.stage);
  return (
    <PeekLink kind={r.id === null ? "run" : "ticket"} id={r.id ?? r.jobKey} title={full} label={full} style={tone && { background: tone.tint }} className={`${tile} ${tone ? "" : "bg-working-bg"} hover:ring-1 hover:ring-working aria-[current=true]:ring-2 aria-[current=true]:ring-accent`}>
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="num shrink-0 font-semibold">{r.name}</span>
        <span className={`truncate font-medium ${tone ? "" : "text-working"}`} style={tone && { color: tone.text }}>{r.stage}</span>
      </span>
      <span className="truncate">{r.title ?? "—"}</span>
      <span className="truncate text-ink-2">{r.project ?? "—"}</span>
      <span className="num truncate text-ink-2">{time}</span>
      <span className="mt-1 h-1 overflow-hidden rounded-full bg-ink/10" aria-hidden>
        {s !== null && r.usualS !== null && <span className={`block h-full rounded-full ${tone ? "" : "bg-working"}`} style={{ width: `${Math.min(100, Math.round((100 * s) / r.usualS))}%`, background: tone?.solid }} />}
      </span>
    </PeekLink>
  );
}

/**
 * One tile per busy slot of a machine: the ticket in it (key, stage, title, repository, time against the usual). The
 * free slots are one line under them, so an idle machine takes little height. The same tiles on Pipeline, Queues and wherever slots are drawn.
 */
export function SlotTiles({ name, running, inEffect, takesWork, now }: { name: string; running: SlotRun[]; inEffect: number; takesWork: boolean; now: Date }) {
  const free = Math.max(0, inEffect - running.length);
  return (
    <>
      {running.length > 0 && (
        <ul className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(8.5rem,1fr))]" aria-label={`Busy slots of ${name}`}>
          {running.map((r) => (
            <li key={r.jobKey} className="min-w-0">
              <BusySlot r={r} nowMs={now.getTime()} />
            </li>
          ))}
        </ul>
      )}
      <p className="num text-[12.5px] text-ink-2">
        {free === 0 ? "No free slot" : `${free} free slot${free === 1 ? "" : "s"} · ${takesWork ? "ready for a job" : "takes no new job"}`}
      </p>
    </>
  );
}
