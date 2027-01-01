/**
 * The plain rules of the shared rows (`TicketRow`, `MachineRow`, src/ui/rows.tsx): the slots and their order, what a
 * list may hide, and how each list's records become row data. No React here, so `npm run test:api` can check that a
 * list shows the same records, in the same order, as the data it was given.
 */
import { prState, type PrResult } from "./pr-state.ts";
import { aboutWhen } from "./queues-map.ts";

/** The slots of a ticket row, in this order, on every list of tickets. */
export const TICKET_SLOTS = ["key", "title", "queue", "repository", "state", "machine", "runTime", "cost", "reason", "changed"] as const;
export type TicketSlot = (typeof TICKET_SLOTS)[number];

/** The slots of a machine row, in this order, on every list of machines. */
export const MACHINE_SLOTS = ["name", "state", "slots", "cpu", "memory", "torca", "agents", "lastReport"] as const;
export type MachineSlot = (typeof MACHINE_SLOTS)[number];

/** The slots a list shows: always the full order, minus what it hides. A list never reorders. */
export const visible = <S extends string>(all: readonly S[], hide: readonly S[] = []): S[] => all.filter((s) => !hide.includes(s));

/** What the shared ticket row takes. */
export type TicketRowData = {
  id: number;
  /** the Bridge's name, only when the workspace has several (on hover) */
  bridge?: string | null;
  title: string | null;
  queue?: string | null;
  /** what the Bridge sends as `project` */
  repository?: string | null;
  state?: string | null;
  /** the pull request's state in words ("open", "draft", "merged", "closed", "conflict"), shown with the state; null = no pull request */
  pr?: string | null;
  machine?: string | null;
  /** already in words: "12 min" */
  runTime?: string | null;
  /** already in words: "$1.20" */
  cost?: string | null;
  /** why it waits, in the Bridge's words or ours */
  reason?: string | null;
  /** when it last changed, as an ISO time (the optional slot `changed`, shown by lists that ask for it) */
  changed?: string | null;
};

/** Slots a list shows only when it asks (`show`): the rest are always shown unless hidden. */
export const OPTIONAL_SLOTS: readonly TicketSlot[] = ["changed"];
/** What to hide: the list's own `hide`, and the optional slots it did not ask for. */
export const hiddenSlots = (hide?: readonly TicketSlot[], show?: readonly TicketSlot[]): TicketSlot[] => [...(hide ?? []), ...OPTIONAL_SLOTS.filter((s) => !show?.includes(s) && !hide?.includes(s))];

/** A ticket of the plan (Next to start, Ready but not in line, a queue's Lines). */
export type LineLike = { waitsForMachine?: boolean; id: number; bridge?: string | null; state?: string; title: string; project: string; queue: string | null; position: number | null; host: string | null; startsAt: string | null; reason: string | null };

/** The same words everywhere for a ticket whose run has no machine yet. */
export const WAITING_FOR_MACHINE = "waiting for a machine";

/** A ticket handed out whose run has no machine yet: no machine ("—"), the reason says it. In a lane the place slot says "next". */
export const waitingRow = (t: LineLike): TicketRowData => ({ id: t.id, bridge: t.bridge, title: t.title, queue: t.queue, repository: t.project, state: t.state, machine: null, reason: WAITING_FOR_MACHINE });

/** "starts ~5 min" in Next to start; in a queue's Lines a ticket in line without a reason says "in line" and when. */
export const lineRow = (t: LineLike, now: Date, kind: "next" | "waiting"): TicketRowData => (t.waitsForMachine ? waitingRow(t) : {
  id: t.id,
  bridge: t.bridge,
  title: t.title,
  queue: t.queue,
  repository: t.project,
  state: t.state,
  machine: t.host,
  reason: kind === "next" ? (t.startsAt ? `starts ${aboutWhen(t.startsAt, now)}` : null) : (t.reason ?? (t.position !== null ? `in line, ${aboutWhen(t.startsAt, now)}` : null)),
});

/** A ticket of the Tickets list (the copy's own columns: no queue, machine or run time is read there). */
export const listRow = (t: { id: number; title: string | null; project: string | null; state: string; costUsd: number | null; prUrl?: string | null; prResult?: PrResult | null }, word: (s: string) => string, usd: (n: number | null | undefined) => string | undefined): TicketRowData => ({
  id: t.id,
  title: t.title,
  repository: t.project,
  state: word(t.state),
  pr: prState({ state: t.state, prUrl: t.prUrl ?? null }, t.prResult),
  cost: usd(t.costUsd) ?? null,
});
