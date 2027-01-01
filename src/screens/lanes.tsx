/**
 * "Next to start, by queue" (/pipeline between the machines and the line, /queues under the machines): one lane per
 * queue, one column per place in the whole pool. A plain view over `LaneGroup`s (src/live/lanes-map.ts); the live pages
 * and the stories pass them in. Rules: docs/ui-rules.md "Next to start, by queue".
 *
 * Wide container (1040 px and up): lane head, then the places as columns, then "+ n more". Narrow: the head over the
 * chips, which wrap, each with its place number. Always an ordered list, lanes in turn order, for a screen reader.
 */
import Link from "next/link";

import { type Chip, type Lane, type LaneGroup } from "@/live/lanes-map";
import { blockedHref } from "@/live/queue-limits";
import { WAITING_FOR_MACHINE } from "@/live/row-map";
import { PeekLink } from "@/live/peek";
import { aboutWhen, type PlanState } from "@/live/queues-map";
import { Card } from "@/ui/kit";
import { TicketRow, type TicketRowData, type TicketSlot } from "@/ui/rows";
import { StatusBadge } from "@/ui/status";

import { WaitingLine } from "./lanes-waiting";
import { NewQueue, READY_NOT_IN_LINE, type CanChange } from "./queues";

export const SHARED_ORDER = "Tickets start in one shared order. Make a queue or change one to put some projects first.";
const small = "text-[12.5px] text-ink-3";

/** What a lane shows of each ticket in it: key and title, and "place · about when" in the reason slot. The rest is the lane's own or unknown. */
const CHIP_HIDE: TicketSlot[] = ["queue", "repository", "state", "machine", "runTime", "cost"];
const chipRow = (c: Chip, now: Date): TicketRowData => ({ id: c.id, title: c.title || null, reason: `place ${c.place} · ${aboutWhen(c.startsAt, now)}` });

const waitRow = (c: { id: number; title: string }): TicketRowData => ({ id: c.id, title: c.title || null, reason: `next · ${WAITING_FOR_MACHINE}` });

/** Status word · name · priority · running / limit · ready, always in these slots; then why it cannot start, or nothing ready. */
function LaneHead({ l }: { l: Lane }) {
  const name = (
    <span className="truncate font-medium" title={l.name}>
      {l.name}
    </span>
  );
  return (
    <div className="grid min-w-0 content-start gap-0.5 text-[12.5px]">
      <span className="flex min-w-0 items-center gap-2">
        <StatusBadge word={l.status} />
        {l.id ? (
          <PeekLink kind="queue" id={l.id} className="flex min-h-6 min-w-6 items-center hover:underline pointer-coarse:min-h-11 pointer-coarse:min-w-11" title={`Queue ${l.name}`}>
            {name}
          </PeekLink>
        ) : (
          <span className="flex min-h-6 min-w-0 items-center text-ink-2" title={l.status === "deleted" ? "This queue was deleted since the plan" : "The copy has no queue of this id"}>
            {name}
          </span>
        )}
      </span>
      <span className="num line-clamp-2 text-ink-2">
        {l.priority ?? "—"} · {l.running ?? "—"} / {l.running === null ? "—" : (l.limit ?? "no limit")} running · {l.ready} ready
        {l.machineWait.length > 0 && ` · ${l.machineWait.length} ${WAITING_FOR_MACHINE}`}
      </span>
      {l.attention && (
        <Link href={blockedHref(l)} className="inline-flex min-h-6 min-w-0 items-center truncate text-person hover:underline pointer-coarse:min-h-11" title={`${l.attention}: see the blocked tickets of queue ${l.name}`}>
          {l.attention}
        </Link>
      )}
      {l.why ? (
        <span className="line-clamp-3 text-person" title={l.whyFull ?? `${l.why} · ${l.ready} ready wait`}>
          {l.whyFull ? l.why : `${l.why} · ${l.ready} ready wait`}
        </span>
      ) : l.nothingReady && !l.attention ? (
        <span className="truncate text-ink-3">Nothing ready{l.held !== null ? ` · ${l.held} held` : ""}</span>
      ) : null}
    </div>
  );
}

function LaneRow({ l, now, moreHref, planKnown }: { l: Lane; now: Date; moreHref: (l: Lane) => string; planKnown: boolean }) {
  return (
    <li className="grid min-w-0 gap-2 px-4 py-2.5 @[1040px]:grid-cols-[15rem_minmax(0,1fr)_4.5rem] @[1040px]:items-start @[1040px]:gap-x-3">
      <LaneHead l={l} />
      {l.machineWait.length || l.chips.length ? (
        <ol aria-label={`In line, queue ${l.name}`} className="@container min-w-0 divide-y divide-rule rounded-[8px] ring-1 ring-line">
          {l.machineWait.map((c) => (
            <li key={`wait-${c.id}`} className="min-w-0">
              <TicketRow t={waitRow(c)} hide={CHIP_HIDE} />
            </li>
          ))}
          {l.chips.map((c) => (
            <li key={c.id} className="min-w-0">
              <TicketRow t={chipRow(c, now)} hide={CHIP_HIDE} />
            </li>
          ))}
        </ol>
      ) : l.more > 0 ? (
        <p className={`${small} self-center`}>none in the first places</p>
      ) : l.ready > 0 && planKnown && l.status !== "paused" ? (
        <p className={`${small} self-center`}>
          nothing can start yet ·{" "}
          <Link href={`${moreHref(l)}#${READY_NOT_IN_LINE}`} className="inline-flex min-h-6 items-center text-accent hover:underline pointer-coarse:min-h-11">
            see its tickets
          </Link>
        </p>
      ) : (
        <p className={`${small} self-center`}>—</p>
      )}
      <span className="min-w-0 self-center">
        {l.more > 0 && l.id ? (
          <Link href={moreHref(l)} className="inline-flex min-h-6 items-center text-[12.5px] whitespace-nowrap text-accent hover:underline pointer-coarse:min-h-11">
            + {l.more} more
          </Link>
        ) : l.more > 0 ? (
          <span className={small}>+ {l.more} more</span>
        ) : null}
      </span>
    </li>
  );
}

function Group({ g, now, moreHref, planKnown }: { g: LaneGroup; now: Date; moreHref: (l: Lane) => string; planKnown: boolean }) {
  return (
    <section aria-label={g.bridge ? `Bridge ${g.bridge}` : undefined} className="min-w-0">
      {g.bridge && (
        <h3 className="truncate border-t border-rule bg-sunken px-4 py-1.5 text-[12.5px] font-medium text-ink-2" title={g.bridge}>
          Bridge {g.bridge}
        </h3>
      )}
      <ol aria-label={`Queues${g.bridge ? ` of Bridge ${g.bridge}` : ""}, in the order they take turns`} className="divide-y divide-rule border-t border-rule">
        {g.lanes.map((l) => (
          <LaneRow key={l.key} l={l} now={now} moreHref={moreHref} planKnown={planKnown} />
        ))}
      </ol>
      {g.lanes.length === 0 && (
        <p className={`border-t border-rule px-4 py-3 ${small}`}>Nothing running or ready.{!g.waiting && " Add a ticket to start."}</p>
      )}
      {g.waiting && (
        <WaitingLine label={`${g.waiting.queues} ${g.waiting.queues === 1 ? "queue" : "queues"} waiting for approval · ${g.waiting.held} held`}>
          <ol aria-label={`Queues waiting for approval${g.bridge ? `, Bridge ${g.bridge}` : ""}, most recently changed first`} className="divide-y divide-rule border-t border-rule">
            {g.waiting.lanes.map((l) => (
              <LaneRow key={l.key} l={l} now={now} moreHref={moreHref} planKnown={planKnown} />
            ))}
          </ol>
        </WaitingLine>
      )}
    </section>
  );
}

export type LanesData = {
  groups: LaneGroup[];
  state: PlanState;
};

/**
 * The card. `moreHref`: the line filtered by that queue. `can`: who may make a queue, for the line shown while queues
 * decide nothing. Plan old or Bridge offline: the same mark as the counts strip; no plan: the lanes without chips.
 */
export function LanesCard({ d, now, can, moreHref }: { d: LanesData; now: Date; can: CanChange; moreHref: (l: Lane) => string }) {
  const mark = d.state === "offline" ? "Bridge offline" : d.state === "old" ? "plan old" : null;
  const noPlan = d.state === "too-old" || d.state === "none";
  const groups = noPlan ? d.groups.map((g) => ({ ...g, columns: [], lanes: g.lanes.map((l) => ({ ...l, chips: [], more: 0, why: l.status === "paused" || l.status === "at limit" ? l.why : null, whyFull: null })), waiting: g.waiting && { ...g.waiting, lanes: g.waiting.lanes.map((l) => ({ ...l, chips: [], more: 0 })) } })) : d.groups;
  const shared = groups.length > 0 && groups.every((g) => g.decidesNothing);
  return (
    <div className="@container">
      <Card title="Next to start, by queue" meta="queues with work, in the order they take turns · the first 12 places" actions={mark ? <StatusBadge word={mark} kind="wrong" /> : undefined} flush>
        {shared && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-rule px-4 py-3 text-[13px]">
            <p className="min-w-0 flex-1">{SHARED_ORDER}</p>
            {can.kind !== "member" && <NewQueue can={can} />}
          </div>
        )}
        {noPlan && <p className={`border-t border-rule px-4 py-2.5 ${small}`}>No plan from the Bridge: the places are not known.</p>}
        {groups.length ? (
          groups.map((g) => <Group key={g.bridgeId} g={g} now={now} moreHref={moreHref} planKnown={!noPlan} />)
        ) : (
          <p className={`border-t border-rule px-4 py-3 ${small}`}>The Bridge has not sent its queues yet.</p>
        )}
      </Card>
    </div>
  );
}
