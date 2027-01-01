/**
 * The queue screens of the redesign, as plain views (no database, no fetch; stories feed them made-up data): the queue
 * list's rows and groups, one queue's page (name and what it is about, progress, the "needs you" banner, state chips,
 * every ticket by group) and the body of a queue's side panel. Rules: docs/ui-rules.md, "Queues: one piece of work".
 *
 * A queue is one piece of work and can cover any repository, so nothing here assigns repositories to it. Text from the
 * Bridge (names, titles, tags) is shown as text, clamped, with the whole text on hover. An empty value is "—" or a plain phrase.
 */
import Link from "next/link";
import { Fragment, type ReactNode } from "react";

import { PageNav } from "@/live/page-nav";
import { StateChips } from "@/live/state-chips";
import { PeekLink } from "@/live/peek";
import { statusWord } from "@/live/queue-limits";
import {
  barLabel, doneLine, type ListQueue, everyOf, FILTER_LABEL, needsLine, needsOf, SEGMENT_COLOR, SEGMENT_LABEL, SEGMENTS, totalOf, type Counts, type Filter, type Group,
} from "@/live/queue-progress";
import { tagsLine } from "@/live/queue-tags";
import type { TicketRowData } from "@/live/row-map";
import { Card, Empty, When } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";
import { TicketHead, TicketRow, type TicketSlot } from "@/ui/rows";

const dash = <span className="text-ink-3">—</span>;
const target = "min-h-7 pointer-coarse:min-h-11";

/* ---------- progress ---------- */

/** One bar, one part per kind of state, wider with more tickets; the words are in the legend and in the bar's description. */
export function ProgressBar({ counts, height = "h-2" }: { counts: Counts; height?: string }) {
  const total = totalOf(counts);
  return (
    <div role="img" aria-label={barLabel(counts)} title={barLabel(counts)} className={`flex ${height} w-full gap-0.5 overflow-hidden rounded-full bg-rule`}>
      {total > 0 &&
        SEGMENTS.filter((s) => counts[s] > 0).map((s) => <span key={s} style={{ flex: `${counts[s]} 0 0`, minWidth: 3, background: SEGMENT_COLOR[s] }} />)}
    </div>
  );
}

/** Each part with its colour, its word and its count: the colour is never the only signal. */
export function ProgressLegend({ counts }: { counts: Counts }) {
  const parts = SEGMENTS.filter((s) => counts[s] > 0);
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-ink-2">
      {parts.map((s) => (
        <li key={s} className="inline-flex items-center gap-1.5">
          <span aria-hidden className="size-2.5 rounded-[3px]" style={{ background: SEGMENT_COLOR[s] }} />
          {SEGMENT_LABEL[s]} <b className="num font-semibold text-ink">{counts[s]}</b>
        </li>
      ))}
      {parts.length === 0 && <li className="text-ink-3">No tickets yet</li>}
    </ul>
  );
}

/* ---------- the queue list ---------- */


export const GROUP_TITLE: Record<Group, string> = { needs: "Needs you", working: "Working", finished: "Finished" };
const GROUP_NOTE: Partial<Record<Group, string>> = { finished: "in the last 7 days" };

/** One queue: name and what it is about · progress · what needs doing · last change. The whole row opens the side panel. */
export function QueueListRow({ q, now }: { q: ListQueue; now: Date }) {
  const need = needsLine(q.counts, q.paused);
  const tags = q.tags.length ? tagsLine(q.tags) : null;
  const total = totalOf(q.counts);
  return (
    <PeekLink
      kind="queue"
      id={q.id}
      title={`${q.name}${q.about ? `: ${q.about}` : ""}`}
      className="grid min-h-14 grid-cols-1 content-center gap-x-5 gap-y-1.5 border-t border-rule px-4 py-3 text-left hover:bg-sunken aria-[current=true]:bg-accent-bg @[640px]:grid-cols-[minmax(0,1fr)_13rem_10rem_4.5rem] @[640px]:items-center @[900px]:grid-cols-[minmax(0,1fr)_15rem_12rem_5rem]"
    >
      <span className="min-w-0">
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-semibold">{q.name}</span>
          {q.bridge && <span className="truncate text-[12.5px] text-ink-3">Bridge {q.bridge}</span>}
        </span>
        <span className="block truncate text-[13px] text-ink-2" title={q.about ?? undefined}>
          {q.about ?? dash}
        </span>
        {tags && (
          <span className="block truncate text-[12.5px] text-ink-3" title={tags}>
            {tags}
          </span>
        )}
      </span>
      <span className="grid min-w-0 gap-1">
        <ProgressBar counts={q.counts} />
        <span className="num text-[12px] text-ink-small">{total === 0 ? "No tickets yet" : doneLine(q.counts)}</span>
      </span>
      <span className={`min-w-0 truncate text-[13px] ${need.tone === "needs" ? "font-medium text-wrong" : "text-ink-2"}`} title={need.text}>
        {need.text}
      </span>
      <span className="text-[12.5px] text-ink-small @[640px]:text-right">
        <span className="@[640px]:hidden">Last change </span>
        {q.lastChange ? <When iso={q.lastChange} now={now.toISOString()} /> : dash}
      </span>
    </PeekLink>
  );
}

/** The list's three groups. A group with no queue is left out; no queue at all is `empty`. */
export function QueueGroups({ groups, now, empty }: { groups: Record<Group, ListQueue[]>; now: Date; empty: ReactNode }) {
  const shown = (["needs", "working", "finished"] as const).filter((g) => groups[g].length > 0);
  if (!shown.length) return <>{empty}</>;
  return (
    <>
      {shown.map((g) => (
        <Card key={g} title={GROUP_TITLE[g]} count={groups[g].length} meta={GROUP_NOTE[g]} flush>
          <div>
            {groups[g].map((q) => (
              <QueueListRow key={`${q.bridge ?? ""}/${q.id}`} q={q} now={now} />
            ))}
          </div>
        </Card>
      ))}
    </>
  );
}

/* ---------- one queue's page ---------- */

export type NeedsTicket = { id: number; title: string; state: string };

/**
 * "Needs you": shown when a ticket is stopped or tickets wait for approval. Only what the app can already do: show those
 * tickets, open one, and go to Held, where approving is. Nothing here retries or unblocks: the data layer has no such request.
 */
export function NeedsBanner({ counts, first, filterHref, heldHref }: { counts: Counts; first: NeedsTicket[]; filterHref: string; heldHref: string }) {
  const n = needsOf(counts);
  if (n === 0) return null;
  const stopped = first.find((t) => t.state === "blocked");
  const link = `inline-flex ${target} items-center rounded-[7px] px-3 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] bg-surface hover:bg-sunken text-ink`;
  return (
    <section aria-label="Needs you" className="@container flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[12px] bg-person-bg px-4 py-3 text-[13px] text-ink ring-1 ring-line">
      <span className="font-semibold text-person">✕ {n} ticket{n === 1 ? "" : "s"} need{n === 1 ? "s" : ""} you</span>
      <span className="min-w-0 flex-1 basis-60 text-ink-2">
        {counts.blocked > 0 && (
          <>
            {stopped ? (
              <>
                <b className="num">#{stopped.id}</b> <span title={stopped.title}>{stopped.title.length > 80 ? `${stopped.title.slice(0, 79)}…` : stopped.title}</span> stopped.
              </>
            ) : (
              <>{counts.blocked} stopped.</>
            )}{" "}
            {counts.blocked > 1 && `${counts.blocked - 1} more stopped. `}
          </>
        )}
        {counts.held > 0 && `${counts.held} wait${counts.held === 1 ? "s" : ""} for your approval.`}
      </span>
      <span className="flex flex-wrap gap-2">
        {stopped && (
          <PeekLink kind="ticket" id={stopped.id} className={link}>
            Open #{stopped.id}
          </PeekLink>
        )}
        {counts.held > 0 && (
          <Link href={heldHref} className={link}>
            Review held tickets
          </Link>
        )}
        <Link href={filterHref} className={link}>
          Show them below
        </Link>
      </span>
    </section>
  );
}

export type GroupHead = { group: string | null; total: number; done: number };
export type PageTicket = TicketRowData & { group: string | null };
export type TicketPage = { page: number; pages: number; size: number; total: number; rows: PageTicket[] };

/** The slots of a queue's ticket rows: its own page needs no queue, machine, run time or cost, and adds when it changed. */
const HIDE: TicketSlot[] = ["queue", "machine", "runTime", "cost"];
const SHOW: TicketSlot[] = ["changed"];

/** Consecutive tickets of one group: a group's header (name, "n of m done") stands before its first ticket on the page. */
function sections(rows: PageTicket[]): { group: string | null; rows: PageTicket[] }[] {
  const out: { group: string | null; rows: PageTicket[] }[] = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (last && last.group === r.group) last.rows.push(r);
    else out.push({ group: r.group, rows: [r] });
  }
  return out;
}

/** Every ticket of the queue, by group; no group at all is one plain section. One page at a time, from the database. */
export function QueueTickets({ page, heads, now, counts, filter }: { page: TicketPage; heads: GroupHead[]; now: Date; counts: Counts; filter: Filter | null }) {
  const iso = now.toISOString();
  const grouped = heads.some((h) => h.group !== null);
  const headOf = new Map(heads.map((h) => [h.group, h]));
  const title = filter ? `${FILTER_LABEL[filter]} tickets` : "Tickets";
  return (
    <Card title={title} count={page.total} meta={grouped ? "by group · counts as the Bridge last sent them" : undefined} flush foot={page.total > 0 ? <PageNav page={page.page} pages={page.pages} size={page.size} sizes={[10, 25, 50]} total={page.total} noun="tickets" /> : undefined}>
      <div className="grid gap-3 px-4 pb-3">
        <StateChips counts={counts} current={filter} />
      </div>
      {page.rows.length === 0 ? (
        <div className="border-t border-rule p-4">
          <Empty title={filter ? `No ${FILTER_LABEL[filter].toLowerCase()} tickets` : "No tickets yet"}>{filter ? "Choose All to see every ticket of this queue." : "A ticket joins this queue when the Bridge puts it here."}</Empty>
        </div>
      ) : (
        <>
          <TicketHead hide={HIDE} show={SHOW} />
          {sections(page.rows).map((s, i) => {
            const h = headOf.get(s.group);
            return (
              <Fragment key={`${s.group ?? "\u0000"}/${i}`}>
                {grouped && (
                  <div className="flex min-h-9 items-baseline gap-3 border-y border-rule bg-sunken px-4 py-1.5">
                    <h3 className="min-w-0 truncate text-[13px] font-semibold" title={s.group ?? undefined}>
                      {s.group ?? "No group"}
                    </h3>
                    <span className="num shrink-0 text-[12.5px] text-ink-3">{h ? `${h.done} of ${h.total} done` : "—"}</span>
                  </div>
                )}
                <div className="divide-y divide-rule">
                  {s.rows.map((t) => (
                    <TicketRow key={`${t.bridge ?? ""}/${t.id}`} t={t} hide={HIDE} show={SHOW} now={iso} />
                  ))}
                </div>
              </Fragment>
            );
          })}
        </>
      )}
    </Card>
  );
}

/** The progress card: "4 of 13 tickets done · 3 running now", the bar, the legend with counts; cancelled tickets apart. */
export function ProgressCard({ counts }: { counts: Counts }) {
  const total = totalOf(counts);
  return (
    <Card title="Progress" flush>
      <div className="grid gap-2.5 px-4 pb-4">
        <div className="text-[14px] font-semibold">
          <span className="num">{counts.done}</span> of <span className="num">{total}</span> ticket{total === 1 ? "" : "s"} done
          {counts.running > 0 && <span className="font-normal text-ink-2"> · {counts.running} running now</span>}
        </div>
        <ProgressBar counts={counts} height="h-2.5" />
        <ProgressLegend counts={counts} />
        {counts.cancelled > 0 && <p className="text-[12.5px] text-ink-small">{counts.cancelled} cancelled, not counted above.</p>}
        <p className="text-[12.5px] text-ink-small">Counts only tickets torca has received; the tracker may have more.</p>
      </div>
    </Card>
  );
}

/* ---------- the side panel's body ---------- */

export type PanelTicket = { id: number; title: string; state: string; project: string; updatedAt: string };

const PANEL_SECTIONS: { title: string; of: (s: string) => boolean }[] = [
  { title: "Needs you", of: (s) => s === "blocked" || s === "held" },
  { title: "Running now", of: (s) => s === "claimed" || s === "running" },
  { title: "Waiting for your review", of: (s) => s === "in_review" },
  { title: "Still to do", of: (s) => !["blocked", "held", "claimed", "running", "in_review", "done", "completed", "cancelled"].includes(s) },
];

/** The panel's slots after the top line: status and what it is about · progress · facts · banner · tickets · full page. */
export function QueuePanelBody({ about, counts, facts, banner, open, fullHref, now }: { about: string | null; counts: Counts; facts: ReactNode; banner?: ReactNode; open: PanelTicket[]; fullHref: string; now: string }) {
  const total = totalOf(counts);
  const shown = open.length;
  const unfinished = total - counts.done;
  return (
    <div className="grid gap-4">
      <div className="grid gap-2">
        <div className="text-[13px] text-ink-2">
          <b className="num font-semibold text-ink">{counts.done}</b> of <span className="num">{total}</span> tickets done{counts.running > 0 && ` · ${counts.running} running now`}
        </div>
        <ProgressBar counts={counts} />
        <ProgressLegend counts={counts} />
        <p className="sr-only">{about ?? "No ticket yet"}</p>
      </div>
      {facts}
      {banner}
      {PANEL_SECTIONS.map((sec) => {
        const items = open.filter((t) => sec.of(t.state));
        if (!items.length) return null;
        return (
          <section key={sec.title} aria-label={sec.title}>
            <h3 className="mb-1 flex items-baseline gap-2 text-[13px] font-semibold">
              {sec.title} <span className="num font-normal text-ink-3">{items.length}</span>
            </h3>
            <ul className="divide-y divide-rule rounded-[10px] ring-1 ring-line">
              {items.map((t) => (
                <li key={t.id} className="grid min-h-11 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 px-3 py-1.5 text-[13px]">
                  <StatusBadge word={t.state.replace(/_/g, " ")} />
                  <span className="min-w-0">
                    <span className="flex min-w-0 gap-2">
                      <PeekLink kind="ticket" id={t.id} className="num inline-flex min-h-6 shrink-0 items-center font-semibold text-accent hover:underline pointer-coarse:min-h-11">
                        #{t.id}
                      </PeekLink>
                      <span className="truncate" title={t.title}>
                        {t.title}
                      </span>
                    </span>
                    <span className="block truncate text-[12.5px] text-ink-3">
                      {t.project || "—"} · <When iso={t.updatedAt} now={now} />
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {counts.done > 0 && (
        <h3 className="flex items-baseline gap-2 text-[13px] font-semibold">
          Done <span className="num font-normal text-ink-3">{counts.done}</span>
        </h3>
      )}
      {unfinished > shown && <p className="text-[12.5px] text-ink-small">Showing the first {shown} of {unfinished} tickets that are not done.</p>}
      <p>
        <Link href={fullHref} className={`inline-flex ${target} items-center text-[13px] text-accent hover:underline`}>
          Show all {everyOf(counts)} tickets
        </Link>
      </p>
    </div>
  );
}

/** The status badge of a queue, for the panel's top line. */
export const queueStatus = (q: Parameters<typeof statusWord>[0]) => statusWord(q);
