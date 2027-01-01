/**
 * The queue screens, as plain views over the data they are given (no database, no fetch): "what is next" on
 * /pipeline, the queue list on /queues and one queue on /queues/<name>. The live pages (src/live/queues-live.tsx) read
 * the copy and pass it in; the stories pass made-up data. Rules: docs/ui-rules.md "What is next and queues".
 *
 * Every string from the Bridge (titles, reasons, names) is shown as text, clamped, with the full text on hover.
 */
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { CommandCopy } from "@/live/command-copy";
import { PageNav } from "@/live/page-nav";
import { PeekLink } from "@/live/peek";
import { statusWord } from "@/live/queue-limits";
import { groupQueues } from "@/live/queue-progress";
import { filterByTags, tagsInUse, tagsLine, toggleTag } from "@/live/queue-tags";
import { aboutWhen, COMMANDS, isOpen, isShown, LAST_WITHOUT_QUEUES, PLAN_VERSION, restoreLeft, type PlanState, type QueuesState } from "@/live/queues-map";
import { Card, Empty, When } from "@/ui/kit";
import { lineRow } from "@/live/row-map";
import { MachineHead, MachineRow, SlotTiles, TicketHead, TicketRow, type SlotRun, type TicketSlot } from "@/ui/rows";
import { PhaseLegend } from "@/ui/phases";
import { StatusBadge } from "@/ui/status";

import { queueFactItems } from "./queue-facts";
import { QueueGroups } from "./queue-progress";

/* ---------- data the views take ---------- */

export type LineItem = {
  id: number;
  /** the Bridge's name, only when the workspace has several (each has its own line) */
  bridge?: string | null;
  state?: string;
  title: string;
  project: string;
  /** the queue's present name; null when the Bridge did not say */
  queue: string | null;
  position: number | null;
  host: string | null;
  startsAt: string | null;
  reason: string | null;
  /** handed out, its run has no machine yet: shown first in Next to start */
  waitsForMachine?: boolean;
};
/** The address of "Ready, but not in the line" in the page: a lane that cannot start links to it. */
export const READY_NOT_IN_LINE = "ready-not-in-line";
export type Paged<T> = { page: number; pages: number; size: number; total: number; rows: T[] };
export type HeldItem = { id: number; /** the Bridge's name, only when the workspace has several */ bridge?: string | null; title: string; project: string; queue: string | null; updatedAt: string };
export type { SlotRun };
export type Machine = { name: string; peek: string; status: string; /** what the machine row shows besides name and state; left out: a dash */ slots?: string; cpu?: string; memory?: string; torca?: string; agents?: string; lastReport?: string; why?: string; used: number; inEffect: number; max: number | null; /** it starts new jobs now */ takesWork: boolean; running: SlotRun[]; next: { id: number; title: string; startsAt: string | null }[]; /** its Bridge, and whether it is paused or draining: what the action bar needs */ bridgeId?: string; paused?: boolean; draining?: boolean };
export type NextData = {
  state: PlanState;
  /** the pass whose picture the plan is (the oldest when several Bridges send one) */
  asOf: string | null;
  cut: boolean;
  /** the torca versions of the workspace's Bridges, for "too old" */
  versions: string[];
  counts: { running: number; next: number; waiting: number; held: number };
  machines: Machine[];
  next: Paged<LineItem>;
  waiting: Paged<LineItem>;
  held: { total: number; rows: HeldItem[] };
  fromTickets: boolean;
  heldHref: string;
  /** names of Bridges that sent no plan while another did */
  withoutPlan?: string[];
};

export type QueueItem = {
  /** the Bridge's name, only when the workspace has several */
  bridge?: string | null;
  /** its Bridge's id (the live screens; a queue id means nothing without it) */
  bridgeId?: string;
  id: string;
  name: string;
  priority: string;
  weight: number;
  sharePct: number;
  maxRunning: number | null;
  isDefault: boolean;
  paused: boolean;
  projects: string[];
  running: number;
  ready: number;
  held: number;
  /** torca 1.10: sorted labels (none from an older Bridge) */
  tags: string[];
  /** torca 1.10 counts; null: the Bridge did not send them, shown as a dash, never 0 */
  inReview: number | null;
  blocked: number | null;
  stuck: number | null;
  /** `blocked` or `stuck` is above 0 */
  needsAttention: boolean;
  changedAt: string | null;
  changedBy: string | null;
  deletedAt: string | null;
  /** closed: kept with its settings, and opened again by the next ticket; missing or null: open */
  closedAt?: string | null;
  oldNames: Record<string, string>;
  route: string | null;
  /** the budget that names this queue (`queue:<name>`), and whether it is reached; null: none */
  budget?: { text: string; reached: boolean } | null;
  /** a pause that names this queue (`queue:<name>`) rather than the queue's own flag; its reason */
  pause?: { reason: string | null } | null;
  /** runs not started on this queue's route: one line under the queue */
  routeLine?: { route: string; unstarted: number; seenAt: string | null } | null;
  /** asked for here; the Bridge has not made it yet: it cannot be opened or changed */
  waiting?: boolean;
  /** counted from its tickets (src/db/queue-view.ts): ticket count per state, the first ticket's title, the newest ticket change */
  progress?: { byState: Record<string, number>; about: string | null; lastChange: string | null };
};

/**
 * Who may make and change queues here, decided on the server: an admin with a Bridge that takes the requests; a member
 * (sees everything, and one line in place of the buttons); or switched off, with the line on how to switch it on.
 */
export type CanChange = { kind: "admin" } | { kind: "member" } | { kind: "off"; line: string };
export const ADMIN_ONLY = "Only an admin can make or change queues.";
/** The buttons of one queue (Pause or Resume; Restore when deleted), at the right end of its row. */
export type QueueActionsSlot = (q: QueueItem) => ReactNode;

/* ---------- small parts ---------- */

const cell = "min-w-0 truncate";
const small = "text-[12.5px] text-ink-3";
const FORECAST = "Machine and time are a forecast from the last plan, not a promise.";

function Chip({ href, on, children }: { href: string; on: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={on ? "page" : undefined}
      className={`inline-flex min-h-7 max-w-[14rem] items-center truncate rounded-[6px] px-2.5 text-[13px] pointer-coarse:min-h-11 ${on ? "bg-accent-bg font-semibold text-accent" : "text-ink-2 hover:text-ink"}`}
    >
      {children}
    </Link>
  );
}

/** The tags in use as chips; more than one chosen means all must match. Nothing in use and nothing chosen: no filter. */
export type TagFilterOf = { chosen: string[]; href: (chosen: string[]) => string };
function TagFilter({ f, inUse }: { f: TagFilterOf; inUse: string[] }) {
  const tags = [...new Set([...inUse, ...f.chosen])].sort();
  if (!tags.length) return null;
  return (
    <nav aria-label="Tags" className="flex flex-wrap items-center gap-1 border-t border-rule px-4 py-2">
      <span className="mr-1 text-[12.5px] text-ink-3">Tags</span>
      {tags.map((t) => (
        <Chip key={t} href={f.href(toggleTag(f.chosen, t))} on={f.chosen.includes(t)}>
          {t}
        </Chip>
      ))}
      {f.chosen.length > 0 && (
        <Link href={f.href([])} className="inline-flex min-h-7 items-center rounded-[6px] px-2.5 text-[13px] text-accent hover:underline pointer-coarse:min-h-11">
          Clear
        </Link>
      )}
    </nav>
  );
}

/** Says once why the screen shows less than it could: Bridge offline, too old, plan old, no plan yet. */
export function PlanNotice({ state, versions, asOf, now, withoutPlan = [] }: { state: PlanState; versions: string[]; asOf: string | null; now: Date; withoutPlan?: string[] }) {
  if (state === "live") {
    if (!withoutPlan.length) return null;
    return (
      <p role="status" className="rounded-[10px] bg-person-bg px-4 py-2.5 text-[13px] text-ink ring-1 ring-line">
        No plan from {withoutPlan.join(", ")}: the ready tickets of {withoutPlan.length > 1 ? "these Bridges" : "this Bridge"} are below under “Ready, but not in the line”, without a reason.
      </p>
    );
  }
  const text: Record<Exclude<PlanState, "live">, ReactNode> = {
    offline: <>The Bridge is offline: this is the plan as it was{asOf ? <> at <When iso={asOf} now={now.toISOString()} /></> : null}. Nothing here is live.</>,
    "too-old": (
      <>
        This Bridge runs torca {versions.join(", ") || "of an unknown version"}, which sends no plan. Upgrade it to torca {PLAN_VERSION} or later to see what starts next and where. Below: what the tickets
        alone say.
      </>
    ),
    old: <>The plan is old: the Bridge could not work out a newer one. Order, machines and times may be out of date.</>,
    none: <>The Bridge has sent no plan yet. Below: what the tickets alone say.</>,
  };
  const tone = state === "offline" ? "bg-wrong-bg text-wrong" : "bg-person-bg text-ink";
  return (
    <p role="status" className={`rounded-[10px] px-4 py-2.5 text-[13px] ring-1 ring-line ${tone}`}>
      {text[state]}
    </p>
  );
}

function Count({ label, n }: { label: string; n: number | null }) {
  return (
    <div className="grid content-start gap-0.5 px-4 py-3 @[520px]:min-w-[7rem]">
      <span className="num text-[22px] leading-7 font-semibold">{n === null ? "—" : n.toLocaleString("en-US")}</span>
      <span className="text-[12.5px] text-ink-2">{label}</span>
    </div>
  );
}

export function CountsStrip({ d, now }: { d: Pick<NextData, "counts" | "asOf" | "state" | "cut" | "fromTickets">; now: Date }) {
  const mark = d.state === "offline" ? "Bridge offline" : d.state === "old" ? "plan old" : null;
  return (
    <div className="@container">
      <section aria-label="Counts" className="grid grid-cols-2 rounded-[12px] bg-surface shadow-card ring-1 ring-line @[520px]:flex @[520px]:flex-wrap @[520px]:items-stretch @[520px]:divide-x @[520px]:divide-rule">
        <Count label="running" n={d.counts.running} />
        <Count label="next to start" n={d.fromTickets && d.counts.next === 0 ? null : d.counts.next} />
        <Count label={d.fromTickets ? "ready, order unknown" : "ready, not in line"} n={d.counts.waiting} />
        <Count label="held" n={d.counts.held} />
        <div className="col-span-2 grid content-center gap-1 border-t border-rule px-4 py-3 text-[12.5px] text-ink-2 @[520px]:ml-auto @[520px]:border-t-0">
          <span>
            as of {d.asOf ? <When iso={d.asOf} now={now.toISOString()} /> : "—"}
            {d.cut && " · the line stops at its most tickets"}
          </span>
          {mark && <StatusBadge word={mark} kind="wrong" />}
        </div>
      </section>
    </div>
  );
}

/** The phase legend, then one row per worker (the shared `MachineRow`), its slot tiles under it, then what it likely starts next. */
export function MachineCards({ machines, now, actions }: { machines: Machine[]; now: Date; /** the action bar of a machine, at the right end of its row */ actions?: (m: Machine) => ReactNode }) {
  if (!machines.length) return <p className={small}>No worker has reported to this workspace.</p>;
  return (
    <div className="@container min-w-0 overflow-hidden rounded-[12px] bg-surface shadow-card ring-1 ring-line">
      <PhaseLegend />
      <MachineHead actions={actions ? "5.5rem" : false} />
      <div className="divide-y divide-rule">
      {machines.map((m) => (
        <article key={m.peek} className="grid min-w-0 content-start gap-2.5 pb-3">
          <MachineRow m={machineData(m)} actions={actions?.(m)} actionsWidth="5.5rem" />
          <div className="grid gap-2.5 px-3">
            <SlotTiles name={m.name} running={m.running} inEffect={m.inEffect} takesWork={m.takesWork} now={now} />
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
              <span className={small}>Likely next</span>
              {m.next.length ? (
                m.next.map((t) => (
                  <PeekLink key={t.id} kind="ticket" id={t.id} title={t.title || `#${t.id}`} className="num inline-flex min-h-6 items-center gap-1 hover:underline pointer-coarse:min-h-11">
                    <span className="text-accent">#{t.id}</span>
                    <span className="text-ink-2">{aboutWhen(t.startsAt, now)}</span>
                  </PeekLink>
                ))
              ) : (
                <span className="text-ink-3">—</span>
              )}
            </div>
          </div>
        </article>
      ))}
      </div>
    </div>
  );
}

/** A worker as the shared row shows it; slots as "2 of 4" (and "of 16" when fewer are in effect than the most). */
export const machineData = (m: Machine) => ({
  name: m.name,
  peek: m.peek,
  state: m.status,
  why: m.why,
  slots: m.slots ?? `${m.used} of ${m.inEffect}${m.max !== null && m.max !== m.inEffect ? ` (most ${m.max})` : ""}`,
  cpu: m.cpu,
  memory: m.memory,
  torca: m.torca,
  agents: m.agents,
  lastReport: m.lastReport,
});

function MachinesSection({ machines, now }: { machines: Machine[]; now: Date }) {
  return (
    <section aria-label="Machines" className="grid gap-2">
      <h2 className="text-[14px] font-semibold">Machines</h2>
      <MachineCards machines={machines} now={now} />
    </section>
  );
}

/** Slots no list of waiting tickets has a value for: not yet running, so no run time and no cost. */
const WAITING_HIDE: TicketSlot[] = ["runTime", "cost"];
export function LineCard({ title, kind, p, now, empty, pageParam, meta, id }: { id?: string; title: string; kind: "next" | "waiting"; p: Paged<LineItem>; now: Date; empty: ReactNode; pageParam: string; meta?: ReactNode }) {
  return (
    <Card
      id={id}
      title={title}
      count={p.total}
      meta={meta}
      flush
      foot={p.total > p.size ? <PageNav page={p.page} pages={p.pages} size={p.size} sizes={[p.size]} total={p.total} noun="tickets" pageParam={pageParam} sizeParam={`${pageParam}_size`} /> : undefined}
    >
      {p.rows.length ? (
        <div className="@container">
          <TicketHead hide={WAITING_HIDE} />
          <div className="divide-y divide-rule">
            {p.rows.map((t, i) => (
              <Fragment key={`${t.bridge ?? ""}/${t.id}`}>
                {t.bridge && t.bridge !== p.rows[i - 1]?.bridge && (
                  <h3 className="truncate bg-sunken px-4 py-1.5 text-[12.5px] font-medium text-ink-2" title={t.bridge}>
                    Bridge {t.bridge}
                  </h3>
                )}
                <TicketRow t={lineRow(t, now, kind)} hide={WAITING_HIDE} />
              </Fragment>
            ))}
          </div>
        </div>
      ) : (
        <p className="border-t border-rule px-4 py-3 text-[13px] text-ink-3">{empty}</p>
      )}
    </Card>
  );
}

/** Held tickets are in no run and not waiting for a machine: their slots are the key, title, queue, repository and state. */
const HELD_HIDE: TicketSlot[] = ["machine", "runTime", "cost", "reason"];

export function HeldCard({ held, href }: { held: NextData["held"]; href: string; now?: Date }) {
  return (
    <Card title="Held" count={held.total} meta="waiting for approval · the newest 6" flush actions={held.total > 0 ? <Link href={href} className="inline-flex min-h-7 items-center text-[13px] text-accent hover:underline pointer-coarse:min-h-11">All held tickets</Link> : undefined}>
      {held.rows.length ? (
        <div className="@container border-t border-rule">
          <TicketHead hide={HELD_HIDE} />
          <div className="divide-y divide-rule">
            {held.rows.map((t) => (
              <TicketRow key={`${t.bridge ?? ""}/${t.id}`} t={{ id: t.id, bridge: t.bridge, title: t.title, queue: t.queue, repository: t.project, state: "held" }} hide={HELD_HIDE} />
            ))}
          </div>
        </div>
      ) : (
        <p className="border-t border-rule px-4 py-3 text-[13px] text-ink-3">No ticket is held.</p>
      )}
      {held.rows.length > 0 && (
        <div className="border-t border-rule px-4 py-3">
          <CommandCopy label={`Approve #${held.rows[0].id}${held.rows[0].bridge ? ` · ${held.rows[0].bridge}` : ""}`} cmd={COMMANDS.approve(held.rows[0].id)} />
        </div>
      )}
    </Card>
  );
}

/** The plan (on Live, between what runs and what needs a person): counts, machines, next to start, ready but not in line, held. */
export function NextScreen({ d, now, lanes, top, runs, needs }: {
  d: NextData;
  now: Date;
  /** "Next to start, by queue" (src/screens/lanes.tsx) */
  lanes?: ReactNode;
  /** on Live: replaces the Machines section (the map view puts the map here) */
  top?: ReactNode;
  /** on Live: what runs, between the machines and what starts next */
  runs?: ReactNode;
  /** on Live: what needs a person, above what starts next; without it the Held card stands at the end */
  needs?: ReactNode;
}) {
  // torca moves only held and ready tickets, not one that waits for a retry; the first in line needs no help
  const movable = d.next.rows.filter((t) => t.state !== "retry");
  const example = movable[1] ?? movable[0];
  return (
    <div className="grid min-w-0 gap-4">
      <PlanNotice state={d.state} versions={d.versions} asOf={d.asOf} now={now} withoutPlan={d.withoutPlan} />
      <CountsStrip d={d} now={now} />
      {top ?? <MachinesSection machines={d.machines} now={now} />}
      {runs}
      {needs}
      {lanes}
      <LineCard
        title="Next to start"
        kind="next"
        p={d.next}
        now={now}
        pageParam="next_page"
        meta={FORECAST}
        empty={d.fromTickets ? "No plan from the Bridge: the order is not known." : "Nothing is in line to start."}
      />
      {example && (
        <div className="grid gap-2 @container">
          <CommandCopy label={`Start #${example.id} first${example.bridge ? ` · ${example.bridge}` : ""}`} cmd={COMMANDS.moveTop(example.id)} />
          <CommandCopy label="Raise its priority" cmd={COMMANDS.priority(example.id)} />
        </div>
      )}
      <LineCard
        title={d.fromTickets ? "Ready" : "Ready, but not in the line"}
        kind="waiting"
        id={READY_NOT_IN_LINE}
        p={d.waiting}
        now={now}
        pageParam="wait_page"
        meta={d.fromTickets ? "highest priority first, as the tickets say; the reason needs a plan" : "why each waits, as the Bridge wrote it"}
        empty={d.fromTickets ? "No ticket is ready." : "Every ready ticket is in the line."}
      />
      {!needs && <HeldCard held={d.held} href={d.heldHref} now={now} />}
    </div>
  );
}

/* ---------- queues ---------- */

/** "New queue": a button for an admin, the line for a member, the command and how to switch it on otherwise. */
export function NewQueue({ can }: { can: CanChange }) {
  if (can.kind === "admin")
    return (
      <Link href="/queues/new" className="inline-flex min-h-8 items-center justify-center justify-self-start rounded-[7px] bg-ink px-3 text-[13.5px] font-medium text-white hover:bg-[#22324a] pointer-coarse:min-h-11">
        New queue
      </Link>
    );
  if (can.kind === "member") return <p className="self-center text-[12.5px] text-ink-small">{ADMIN_ONLY}</p>;
  return (
    <div className="grid gap-1">
      <CommandCopy label="New queue" cmd={COMMANDS.newQueue()} />
      <p className="text-[12.5px] text-ink-small">{can.line}</p>
    </div>
  );
}

export function QueuesScreen({ queues, now, lanes, state, versions, can = { kind: "off", line: "" }, actions, waiting = [], limits, tags }: { queues: QueueItem[]; now: Date; /** "Next to start, by queue", under the list */ lanes?: ReactNode; state: QueuesState; versions: string[]; can?: CanChange; actions?: QueueActionsSlot; waiting?: QueueItem[]; /** the Pauses and Budgets sections */ limits?: ReactNode; /** the tag filter of the list (`?tag=`) */ tags?: TagFilterOf }) {
  const shown = [...queues.filter(isOpen).filter(isShown), ...waiting];
  const live = filterByTags(shown, tags?.chosen ?? []);
  const pendingRows = live.filter((q) => q.waiting);
  const groups = groupQueues(live.filter((q) => !q.waiting), now);
  const gone = queues.filter((q) => q.deletedAt);
  const closed = queues.filter((q) => q.closedAt && !q.deletedAt).sort((a, b) => Date.parse(b.closedAt!) - Date.parse(a.closedAt!));
  return (
    <div className="grid min-w-0 gap-4">
      {state === "offline" && (
        <p role="status" className="rounded-[10px] bg-wrong-bg px-4 py-2.5 text-[13px] text-wrong ring-1 ring-line">
          The Bridge is offline: these are the queues as it last sent them. Nothing here is live.
        </p>
      )}
      {tags && (tags.chosen.length > 0 || tagsInUse(shown).length > 0) && (
        <Card flush>
          <TagFilter f={tags} inUse={tagsInUse(shown)} />
        </Card>
      )}
      <QueueGroups
        groups={groups}
        now={now}
        empty={
          <Card title="Queues" count={0} flush>
            <div className="border-t border-rule p-4">
              <Empty title={shown.length ? "No queue to show" : state === "too-old" ? "No queues from this Bridge" : "No queues yet"}>{shown.length ? (tags?.chosen.length ? "No queue has all these tags. Take a tag off, or clear the filter." : "Queues with unfinished tickets, and those finished in the last 7 days, are listed here.") : state === "too-old" ? `This Bridge runs torca ${versions.join(", ")}. Queues need a release after ${LAST_WITHOUT_QUEUES}: upgrade the Bridge to see them here.` : "The Bridge has not sent its queues yet."}</Empty>
            </div>
          </Card>
        }
      />
      {pendingRows.length > 0 && (
        <Card title="Waiting for the Bridge" count={pendingRows.length} meta="asked for here; the Bridge has not made them yet" flush>
          <ul className="divide-y divide-rule border-t border-rule">
            {pendingRows.map((q) => (
              <li key={`${q.bridge ?? ""}/${q.id}`} className="flex min-h-11 items-center gap-3 px-4 py-2 text-[13px] text-ink-2" title="Waiting for the Bridge to make it">
                <span className="truncate font-medium">{q.name || "a made-up name"}</span>
                <span className="shrink-0 text-ink-3">waiting for the Bridge</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {/* with changes on, "New queue" is in the page header; here only the command and how to switch it on */}
      {can.kind === "off" && (
        <Card flush>
          <div className="grid gap-2 px-4 py-3 @container">
            <NewQueue can={can} />
          </div>
        </Card>
      )}
      {closed.length > 0 && (
        <Card title="Closed" count={closed.length} meta="nothing is lost: a new ticket opens the queue again" flush>
          <ul className="divide-y divide-rule border-t border-rule">
            {closed.map((q) => (
              <li key={`${q.bridge ?? ""}/${q.id}`} className="grid min-h-12 items-center gap-x-4 gap-y-1 px-4 py-2 text-[13px] @[760px]:grid-cols-[minmax(0,1fr)_10rem_minmax(0,33rem)]">
                <span className="truncate font-medium" title={q.name}>{q.name}{q.bridge && <span className="font-normal text-ink-3"> · Bridge {q.bridge}</span>}</span>
                <span className="text-ink-2">closed <When iso={q.closedAt!} now={now.toISOString()} /></span>
                <CommandCopy label="Reopen" cmd={COMMANDS.reopen(q)} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {gone.length > 0 && (
        <Card title="Deleted, can be restored" count={gone.length} meta="for 7 days after deletion" flush>
          <ul className="divide-y divide-rule border-t border-rule">
            {gone.map((q) => (
              <li key={`${q.bridge ?? ""}/${q.id}`} className="grid min-h-12 items-center gap-x-4 gap-y-1 px-4 py-2 text-[13px] @[760px]:grid-cols-[minmax(0,1fr)_10rem_minmax(0,33rem)]">
                <span className="truncate font-medium" title={q.name}>{q.name}{q.bridge && <span className="font-normal text-ink-3"> · Bridge {q.bridge}</span>}</span>
                <span className="text-ink-2">{restoreLeft(q.deletedAt!, now)}</span>
                {actions && can.kind === "admin" ? <span className="flex justify-end">{actions(q)}</span> : can.kind === "member" ? <span className="text-right text-ink-3" aria-hidden>—</span> : <CommandCopy label="Restore" cmd={COMMANDS.restore(q)} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
      {limits}
      {lanes}
    </div>
  );
}

export type QueueTab = "tickets" | "held" | "settings" | "activity";
export const QUEUE_TABS: QueueTab[] = ["tickets", "held", "settings", "activity"];
/** `?tab=`: the old Lines and Overview are Tickets; anything unknown is Tickets. */
export const tabOf = (v: string | undefined): QueueTab => (QUEUE_TABS.includes(v as QueueTab) ? (v as QueueTab) : "tickets");

export type ActivityItem = { key: string; at: string; what: string; change: string | null; who: string | null };
export type QueueDetail = {
  q: QueueItem;
  history: Paged<ActivityItem>;
};

export const queueFacts = (q: QueueItem, now: Date) => queueFactItems(q, now);

/** Tickets · Held n · Settings · Activity, in the URL (`?tab=`); Tickets has no parameter. A deleted or closed queue has no Settings. */
export function QueueTabs({ page, tab, held, deleted = false }: { page: string; tab: QueueTab; held: number; deleted?: boolean }) {
  const href = `/queues/${encodeURIComponent(page)}`;
  const label: Record<QueueTab, ReactNode> = { tickets: "Tickets", held: <>Held{"\u00a0"}<span className="num">{held.toLocaleString("en-US")}</span></>, settings: "Settings", activity: "Activity" };
  return (
    <nav aria-label="Queue" className="flex flex-wrap items-center gap-1 rounded-[9px] bg-surface p-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
      {QUEUE_TABS.filter((t) => !(deleted && t === "settings")).map((t) => (
        <Chip key={t} href={t === "tickets" ? href : `${href}?tab=${t}`} on={tab === t}>
          {label[t]}
        </Chip>
      ))}
    </nav>
  );
}

/** One card, as the settings: the form itself has no border. */
export function NewQueueScreen({ form }: { form: ReactNode }) {
  return (
    <Card title="New queue" meta="the Bridge makes it">
      {form}
    </Card>
  );
}

export function QueueSettingsScreen({ page, form, held }: { page: string; form: ReactNode; held: number }) {
  return (
    <div className="grid min-w-0 gap-4">
      <QueueTabs page={page} tab="settings" held={held} />
      <Card title="Settings" meta="as torca queue set; each change shows what happened, with Undo">
        {form}
      </Card>
    </div>
  );
}

export const ACTIVITY_GAP = "Changes made with torca on the Bridge itself write no event, so only the last of them is known, from the queue's own record.";

/** Activity: who changed the queue, when, from what to what, newest first; the queue's own last change first when no event has it. */
export function QueueActivity({ d, now }: { d: QueueDetail; now: Date }) {
  const { q, history: h } = d;
  const newest = h.rows[0]?.at;
  const recordNewer = q.changedAt && h.page === 1 && (!newest || Date.parse(q.changedAt) > Date.parse(newest) + 60_000);
  return (
    <Card
      title="Activity"
      count={h.total}
      meta="changes the Bridge reported as events · newest first"
      flush
      foot={h.total > h.size ? <PageNav page={h.page} pages={h.pages} size={h.size} sizes={[10, 25, 50]} total={h.total} noun="changes" pageParam="history_page" sizeParam="history_size" /> : undefined}
    >
      <div className="@container">
        {(h.rows.length > 0 || recordNewer) && (
          <div className="hidden gap-x-4 border-y border-rule bg-sunken px-4 py-2 text-[12px] font-medium text-ink-3 @[760px]:grid @[760px]:grid-cols-[9rem_10rem_minmax(0,1fr)_10rem]">
            <span>When</span>
            <span>What</span>
            <span>From → to</span>
            <span>Who</span>
          </div>
        )}
        <ul className="divide-y divide-rule">
          {recordNewer && (
            <li className="grid min-h-11 items-center gap-x-4 gap-y-0.5 px-4 py-1.5 text-[13px] @[760px]:grid-cols-[9rem_10rem_minmax(0,1fr)_10rem]">
              <span className="text-ink-2"><When iso={q.changedAt!} now={now.toISOString()} /></span>
              <span>last change</span>
              <span className="text-ink-3">not sent: from the queue&apos;s record</span>
              <span className={cell} title={q.changedBy ?? undefined}>{q.changedBy ?? "—"}</span>
            </li>
          )}
          {h.rows.map((e) => (
            <li key={e.key} className="grid min-h-11 items-center gap-x-4 gap-y-0.5 px-4 py-1.5 text-[13px] @[760px]:grid-cols-[9rem_10rem_minmax(0,1fr)_10rem]">
              <span className="text-ink-2"><When iso={e.at} now={now.toISOString()} /></span>
              <span className={cell} title={e.what}>{e.what}</span>
              <span className={`${cell} ${e.change ? "" : "text-ink-3"}`} title={e.change ?? undefined}>{e.change ?? "not in the event"}</span>
              <span className={`${cell} text-ink-2`} title={e.who ?? undefined}>{e.who ?? "—"}</span>
            </li>
          ))}
        </ul>
        {!h.rows.length && !recordNewer && <p className="border-t border-rule px-4 py-3 text-[13px] text-ink-3">No change of this queue in the copy.</p>}
        <p className="border-t border-rule px-4 py-2.5 text-[12.5px] text-ink-3">{ACTIVITY_GAP}</p>
      </div>
    </Card>
  );
}

/**
 * One queue: name and what it is about, its actions, the tabs, then the tab's content. Tickets (the default) is `main`:
 * progress, the "needs you" banner and every ticket by group, handed in by the live page. Held is the Held list of
 * /held scoped to this queue (`held`; the same rows, checkboxes and Approve n; src/live/held-live.tsx).
 */
export function QueueScreen({ d, now, actions, page, tab = "tickets", main, held, heldCount, about, lastChange, settingsHref }: { d: QueueDetail; now: Date; actions?: ReactNode; page?: string; tab?: Exclude<QueueTab, "settings">; main?: ReactNode; held?: ReactNode; heldCount?: number; /** the title of the queue's first ticket */ about?: string | null; lastChange?: string | null; settingsHref?: string }) {
  const { q } = d;
  const limit = q.maxRunning === null ? "no limit on running" : `at most ${q.maxRunning} running`;
  return (
    <div className="grid min-w-0 gap-4">
      <Link href="/queues" className="inline-flex min-h-7 items-center justify-self-start text-[13px] text-accent hover:underline pointer-coarse:min-h-11">
        ← Queues
      </Link>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          {/* the page's title already names the queue */}
          <p className="mb-1 text-[13px]"><StatusBadge word={statusWord(q)} /></p>
          <p className="truncate text-[14px] text-ink-2" title={about ?? undefined}>{about ?? "—"}</p>
          <p className="text-[12.5px] text-ink-small">
            last change {lastChange ? <When iso={lastChange} now={now.toISOString()} /> : "—"} · priority {q.priority || "—"} · {limit}
            {q.tags.length > 0 && <> · <span title={q.tags.join(" · ")}>{tagsLine(q.tags)}</span></>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {actions}
          {settingsHref && isOpen(q) && (
            <Link href={settingsHref} className="inline-flex min-h-7 items-center rounded-[7px] px-3 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
              Queue settings
            </Link>
          )}
        </div>
      </header>
      {page && <QueueTabs page={page} tab={tab} held={heldCount ?? q.held} deleted={!isOpen(q)} />}
      {tab === "tickets" && (
        <>
          {main}
          <Card title="Change it with torca" meta="what this app cannot do itself">
            <div className="grid gap-2">
              <CommandCopy label="Limit" cmd={COMMANDS.limit(q)} then="how many at once" />
              <CommandCopy label="Move a ticket here" cmd={COMMANDS.assignTicket(q)} then="a ticket number" />
              {q.closedAt && !q.deletedAt && <CommandCopy label="Reopen" cmd={COMMANDS.reopen(q)} />}
              {q.deletedAt && <CommandCopy label="Restore" cmd={COMMANDS.restore(q)} />}
            </div>
          </Card>
        </>
      )}
      {tab === "held" && held}
      {tab === "activity" && <QueueActivity d={d} now={now} />}
    </div>
  );
}

/** While the plan loads: the same slots, empty, so nothing moves when it arrives. */
export function NextLoading() {
  const bar = "h-4 animate-pulse rounded bg-sunken";
  return (
    <div className="grid min-w-0 gap-4" aria-busy="true" aria-label="Loading what is next">
      <div className="h-[76px] rounded-[12px] bg-surface shadow-card ring-1 ring-line" />
      <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(min(100%,16rem),1fr))]">
        {[0, 1, 2].map((i) => (
          <div key={i} className="grid h-36 content-start gap-2 rounded-[12px] bg-surface p-3 shadow-card ring-1 ring-line">
            <div className={`${bar} w-2/3`} />
            <div className={`${bar} w-1/2`} />
          </div>
        ))}
      </div>
      {["Next to start", "Ready, but not in the line", "Held"].map((t) => (
        <Card key={t} title={t} flush>
          <div className="grid gap-3 border-t border-rule p-4">
            <div className={bar} />
            <div className={`${bar} w-5/6`} />
          </div>
        </Card>
      ))}
    </div>
  );
}
