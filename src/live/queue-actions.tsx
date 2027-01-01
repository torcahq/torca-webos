"use client";

/**
 * Making and changing ticket queues from the web app (torca docs/cloud-protocol.md, "Queue requests"): the New queue
 * form, the settings of one queue, and Pause / Resume / Restore at the right end of a queue's row, page and panel.
 * Admins only; the server checks it again (src/server/requests.ts). It uses the one way this app asks a Bridge: the
 * signed requests, the toast with Undo and the role rules of src/live/request-actions.tsx.
 *
 * Rules: docs/ui-rules.md, "Making and changing queues".
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { RequestOptionsT, RequestViewT } from "@/api-schema/v1";

import { CommandCopy } from "./command-copy";
import { addArgs, formProblems, QUEUE_PRIORITIES, queueCommand, setArgs, sharePct, whatThisDoes, type QueueBase, type QueueForm, type QueuePriority } from "./queue-rules";
import { Act, BTN, Instead, Shell, switchOnLine, useRequests, type Ask } from "./request-actions";
import { COMMANDS } from "./queues-map";
import { tagsLine } from "./queue-tags";

export const ADMIN_LINE = "Only an admin can make or change queues.";
export const CHANGED_LINE = "This queue changed while you were looking at it.";

/* ---------- Pause · Resume · Restore ---------- */

/** What a queue's buttons need: its id on its Bridge, and its state and time as the page shows them. */
export type QueueLite = { id: string; name: string; bridgeId: string; paused: boolean; deletedAt: string | null; closedAt?: string | null; changedAt: string | null };

/** `row`: in a list row there is room for the button only; the list says once, at its foot, why there is none. */
export function QueuePauseBar({ q, o, busy, ask, row }: { q: QueueLite; o: RequestOptionsT | null; busy?: boolean; ask: Ask; row?: boolean }) {
  if (!o) return null;
  // there is no request for it yet: a ticket opens it again, or the command
  if (q.closedAt && !q.deletedAt) return row ? <span className="text-[13px] text-ink-3" aria-hidden>—</span> : <CommandCopy label="Reopen" cmd={COMMANDS.reopen(q)} />;
  const name = q.deletedAt ? "queue.restore" : q.paused ? "queue.resume" : "queue.pause";
  const label = q.deletedAt ? "Restore" : q.paused ? "Resume" : "Pause";
  const args: Record<string, unknown> = name === "queue.pause" ? { queue: q.id, until: null } : { queue: q.id };
  const cmd = queueCommand(name, args, () => q.name);
  if (row && (!o.on || !o.takes.includes(name) || o.role !== "admin")) return <span className="text-[13px] text-ink-3" aria-hidden>—</span>;
  if (!o.on || !o.takes.includes(name)) return <Instead label={`${label} ${q.name}`} cmd={cmd} line={switchOnLine(name, o)} />;
  if (o.role !== "admin") return <p className="text-right text-[12.5px] text-ink-small">{ADMIN_LINE}</p>;
  return (
    <div className="flex flex-wrap items-center justify-end gap-1.5">
      {o.bridge_name && !row && <span className="text-[12.5px] text-ink-small">on Bridge {o.bridge_name}</span>}
      <Act disabled={busy || !o.may.includes(name)} label={`${label} queue ${q.name}`} onClick={() => ask(name, args, cmd)}>
        {label}
      </Act>
    </div>
  );
}

/* ---------- the form (pure: stories render this) ---------- */

export type OtherQueue = { id: string; name: string; priority: string; weight: number; isDefault: boolean; changedAt: string | null; oldNames: string[] };
export type FormState =
  | { kind: "idle" }
  | { kind: "sending" }
  /** asked; the Bridge has not answered: nothing can be changed meanwhile */
  | { kind: "waiting" }
  | { kind: "done"; text: string; href?: string }
  /** the Bridge's own sentence, or this app's */
  | { kind: "refused"; reason: string };

const label = "text-[13px] font-medium";
const hint = "text-[12.5px] text-ink-small";
const INPUT = "min-h-7 w-full min-w-0 rounded-[7px] bg-surface px-2 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line)] disabled:bg-sunken disabled:text-ink-3 pointer-coarse:min-h-11";
const PRIMARY = "inline-flex min-h-7 items-center justify-center rounded-[7px] bg-ink px-3 text-[13px] font-medium text-white hover:bg-[#22324a] disabled:cursor-not-allowed disabled:opacity-50 pointer-coarse:min-h-11";

function Slot({ id, title, children, note }: { id?: string; title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="grid gap-1 border-t border-rule py-3 first:border-t-0 @[640px]:grid-cols-[10rem_minmax(0,1fr)] @[640px]:gap-x-4">
      {id ? (
        <label htmlFor={id} className={`${label} @[640px]:pt-1`}>
          {title}
        </label>
      ) : (
        <span className={`${label} @[640px]:pt-1`}>{title}</span>
      )}
      <div className="grid min-w-0 gap-1">
        {children}
        {note}
      </div>
    </div>
  );
}

export type QueueFormProps = {
  mode: "new" | "edit";
  v: QueueForm;
  set: (patch: Partial<QueueForm>) => void;
  /** edit: the queue as the copy has it now */
  base?: QueueBase;
  /** the Bridge's other live queues */
  others: OtherQueue[];
  o: RequestOptionsT | null;
  state: FormState;
  /** the queue changed meanwhile: its values now, in words (the form keeps what was typed) */
  changed?: string | null;
  cancelHref: string;
  /** a choice of Bridge, when the workspace has several (new queue only) */
  bridgePicker?: ReactNode;
  onSubmit: () => void;
  onDelete?: () => void;
};

export function QueueFormView(p: QueueFormProps) {
  const { v, set, base, o, state } = p;
  const isNew = p.mode === "new";
  const admin = o?.role === "admin";
  const need = isNew ? ["queue.add"] : ["queue.set"];
  const on = !!o && o.on && need.every((n) => o.takes.includes(n));
  const canAsk = !!o && admin && on && need.every((n) => o.may.includes(n));
  const locked = !canAsk || state.kind === "sending" || state.kind === "waiting";
  const probs = formProblems(v);
  const same = p.others.filter((q) => q.id !== base?.id && q.priority === v.priority).map((q) => q.weight);
  const pct = sharePct(Number(v.weight), same);
  const changes = !isNew && base ? setArgs(base, v) : null;
  const cmd = isNew ? queueCommand("queue.add", addArgs(v)) : base && changes ? queueCommand("queue.set", changes, () => base.name) : null;
  const dirty = !isNew && base ? !!changes : true;
  const ok = !probs.weight && !probs.maxRunning;
  return (
    <form
      className="@container grid max-w-[44rem] min-w-0 gap-0"
      aria-busy={state.kind === "sending" || state.kind === "waiting"}
      onSubmit={(e) => {
        e.preventDefault();
        if (!locked && ok && (isNew || dirty)) p.onSubmit();
      }}
    >
      {p.changed && (
        <p role="alert" className="mb-3 rounded-[10px] bg-person-bg px-4 py-2.5 text-[13px] ring-1 ring-line">
          <strong className="font-semibold">{CHANGED_LINE}</strong> It is now: {p.changed}. What you typed is kept below; save again to apply it.
        </p>
      )}
      {p.bridgePicker}
      {isNew ? (
        <Slot title="Name" note={<p className={hint}>The name is drawn when the Bridge makes the queue; it shows here and in the list.</p>}>
          <p className="min-h-7 text-[13px] text-ink-2">torca gives it a name of two words.</p>
        </Slot>
      ) : (
        <Slot title="Name" note={<p className={hint}>torca names a queue and the name stays.</p>}>
          <p className="min-h-7 text-[13px] font-medium" title={base?.name}>{base?.name}</p>
        </Slot>
      )}
      <Slot title="Tags" note={<p className={hint}>Tags say what a queue is about and decide nothing. They are set with torca; here they are read-only.</p>}>
        {isNew || !base ? (
          <p className="min-h-7 text-[13px] text-ink-2">Add them after the queue is made, with <code className="rounded-[5px] bg-sunken px-1 font-mono text-[12.5px]">torca queue tag add</code> and its name.</p>
        ) : (
          <div className="grid min-w-0 gap-2">
            <p className="min-h-7 truncate text-[13px] text-ink-2" title={tagsLine(base.tags)}>{tagsLine(base.tags)}</p>
            <CommandCopy label="Add a tag" cmd={COMMANDS.tagAdd(base)} then="a tag" />
          </div>
        )}
      </Slot>
      <Slot id="q-priority" title="Priority" note={<p className={hint}>Strict: a high queue&apos;s tickets start before any normal one&apos;s.</p>}>
        <select id="q-priority" className={`${INPUT} max-w-[12rem]`} value={v.priority} disabled={locked} onChange={(e) => set({ priority: e.target.value as QueuePriority })}>
          {QUEUE_PRIORITIES.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      </Slot>
      <Slot id="q-weight" title="Share" note={<p className={probs.weight ? "text-[12.5px] text-wrong" : hint}>{probs.weight ?? `${pct.toFixed(1)} % of the slots of the ${v.priority} queues (${same.length + 1} with this queue).`}</p>}>
        <input id="q-weight" className={`${INPUT} max-w-[8rem]`} inputMode="numeric" value={v.weight} disabled={locked} aria-invalid={!!probs.weight} onChange={(e) => set({ weight: e.target.value })} />
      </Slot>
      <Slot id="q-max" title="Most running" note={<p className={probs.maxRunning ? "text-[12.5px] text-wrong" : hint}>{probs.maxRunning ?? "Empty: no limit. Counts its running and submitted jobs."}</p>}>
        <input id="q-max" className={`${INPUT} max-w-[8rem]`} inputMode="numeric" value={v.maxRunning} placeholder="no limit" disabled={locked} aria-invalid={!!probs.maxRunning} onChange={(e) => set({ maxRunning: e.target.value })} />
      </Slot>
      <Slot title="What this does">
        <p className="text-[13px]">{whatThisDoes(v, { mode: p.mode, sharePct: pct })}</p>
        {cmd && <CommandCopy label="The same with torca" cmd={cmd} />}
      </Slot>
      <div className="grid gap-2 border-t border-rule pt-3">
        {state.kind === "waiting" && <p role="status" className="text-[13px]">◌ Waiting for the Bridge… {isNew ? "The queue shows as waiting in the list until the Bridge has made it." : "Nothing here can be changed until it answers."}</p>}
        {state.kind === "done" && (
          <p role="status" className="text-[13px] text-good">
            ✓ {state.text}
            {state.href && (
              <>
                {" "}
                <Link className="text-accent hover:underline" href={state.href}>
                  Open it
                </Link>
              </>
            )}
          </p>
        )}
        {state.kind === "refused" && (
          <p role="alert" className="text-[13px] text-wrong">
            Not done: {state.reason}
          </p>
        )}
        {!o ? null : !on ? (
          <Instead label={isNew ? "New queue" : `Change ${base?.name ?? "the queue"}`} cmd={cmd} line={switchOnLine(need[0], o)} />
        ) : !admin ? (
          <p className="text-[13px] text-ink-small">{ADMIN_LINE}</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button type="submit" className={PRIMARY} disabled={locked || !ok || (!isNew && !dirty)}>
              {isNew ? "Create queue" : "Save changes"}
            </button>
            <Link href={p.cancelHref} className={`${BTN} no-underline`}>
              Cancel
            </Link>
            {o.bridge_name && <span className={hint}>on Bridge {o.bridge_name}</span>}
          </div>
        )}
      </div>
      {!isNew && base && !base.isDefault && admin && on && o.may.includes("queue.delete") && (
        <div className="mt-3 grid gap-2 border-t border-rule pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={`${BTN} text-wrong`} disabled={locked} onClick={p.onDelete}>
              Delete
            </button>
          </div>
          <p className={hint}>A queue is deleted only when all its tickets are done or cancelled. Undo or Restore brings it back within 7 days.</p>
        </div>
      )}
    </form>
  );
}

/* ---------- the form, live ---------- */

const fromBase = (b?: QueueBase): QueueForm =>
  b ? { priority: (QUEUE_PRIORITIES as readonly string[]).includes(b.priority) ? (b.priority as QueuePriority) : "normal", weight: String(b.weight), maxRunning: b.maxRunning === null ? "" : String(b.maxRunning) } : { priority: "normal", weight: "1", maxRunning: "" };

/** The queue's values in words, for "changed meanwhile". */
export const valuesInWords = (b: QueueBase) => `${b.priority} priority, share ${b.weight}, most running ${b.maxRunning ?? "no limit"}`;

type Step = { name: string; args: Record<string, unknown>; queue: string | null };
const t = (s: string | null | undefined) => (s ? Date.parse(s) : null);

export type QueueFormLiveProps = {
  mode: "new" | "edit";
  bridges: { id: string; name: string }[];
  /** edit: the queue now, with its Bridge and time */
  base?: QueueBase & { bridgeId: string; changedAt: string | null };
  /** per Bridge: its live queues */
  queues: Record<string, OtherQueue[]>;
  cancelHref: string;
};

export function QueueFormLive(props: QueueFormLiveProps) {
  const { base } = props;
  const router = useRouter();
  const [bridge, setBridge] = useState(base?.bridgeId ?? props.bridges[0]?.id ?? "");
  const others = useMemo(() => props.queues[bridge] ?? [], [props.queues, bridge]);
  const nameOf = useCallback((id: string) => others.find((q) => q.id === id)?.name ?? null, [others]);
  const r = useRequests(bridge || null, nameOf);
  // what was typed, field by field: an untouched field follows the queue as the copy has it
  const [typed, setTyped] = useState<Partial<QueueForm>>({});
  const v: QueueForm = { ...fromBase(base), ...typed };
  // the queue's time when this person started looking; a newer one in the copy is someone else's change
  const [seen, setSeen] = useState<string | null>(base?.changedAt ?? null);
  const [refusedChanged, setRefusedChanged] = useState(false);
  const [state, setState] = useState<FormState>({ kind: "idle" });
  const mine = useRef(new Map<string, Step>());
  const rest = useRef<Step[]>([]);

  const asking = state.kind === "sending" || state.kind === "waiting";
  const changed = base && (refusedChanged || (t(base.changedAt) !== t(seen) && !asking)) ? valuesInWords(base) : null;
  // once the reader has seen the banner after a refusal, the next save is made over the new values
  const shownAt = changed && base ? base.changedAt : seen;

  const send = useCallback(
    async (s: Step, shownAt: string | null) => {
      const shown = s.name === "queue.add" ? {} : { changed_at: shownAt };
      const id = await r.ask({ bridge, name: s.name, args: s.args, shown }, queueCommand(s.name, s.args, nameOf), false);
      if (typeof id !== "string") {
        // refused here, before signing: the queue changed meanwhile, or why not
        rest.current = [];
        const reason = id?.error ?? "Not sent.";
        if (reason.startsWith(CHANGED_LINE)) {
          setRefusedChanged(true);
          router.refresh();
        }
        setState({ kind: "refused", reason });
        return false;
      }
      mine.current.set(id, s);
      setState({ kind: "waiting" });
      return true;
    },
    [r, bridge, nameOf, router],
  );

  // follow this form's requests: the next step once one is done, the Bridge's sentence when it refuses
  useEffect(() => {
    for (const p of r.pendings) {
      const s = mine.current.get(p.view.id);
      if (!s || ["waiting", "sent"].includes(p.view.state)) continue;
      mine.current.delete(p.view.id);
      const view: RequestViewT = p.view;
      if (view.state === "done") {
        const res = view.result ?? {};
        const at = typeof res.changed_at === "string" ? res.changed_at : null;
        if (s.queue && s.queue === base?.id && at) setSeen(at);
        const next = rest.current.shift();
        if (next) {
          void send(next, next.queue === base?.id && at ? at : (others.find((q) => q.id === next.queue)?.changedAt ?? null));
          continue;
        }
        setTyped({});
        router.refresh();
        if (s.name === "queue.add") {
          const n = typeof res.name === "string" ? res.name : null;
          setState({ kind: "done", text: n ? `Queue ${n} is made. It opens once the Bridge has sent it.` : "The Bridge made the queue. Its name shows in the list once it has sent it.", href: n ? `/queues/${encodeURIComponent(n)}` : "/queues" });
        } else setState({ kind: "done", text: "Done." });
      } else {
        rest.current = [];
        if (view.state === "undone") setState({ kind: "idle" });
        else {
          // the Bridge's own sentence; a queue that changed meanwhile shows in the banner once the copy has it
          // (its time is then newer than the one this form started from)
          if (view.code === "changed") router.refresh();
          setState({ kind: "refused", reason: view.reason || (view.code === "changed" ? CHANGED_LINE : "The Bridge did not do it.") });
        }
      }
    }
  }, [r.pendings, base?.id, others, router, send]);

  const go = async (steps: Step[]) => {
    if (!steps.length) return;
    setState({ kind: "sending" });
    setRefusedChanged(false);
    setSeen(shownAt);
    r.setError(null);
    const [first, ...more] = steps;
    rest.current = more;
    await send(first, first.queue === base?.id ? shownAt : (others.find((q) => q.id === first.queue)?.changedAt ?? null));
  };

  const onSubmit = () => {
    if (props.mode === "new") return go([{ name: "queue.add", args: addArgs(v), queue: null }]);
    if (!base) return;
    const set = setArgs(base, v);
    const steps: Step[] = set ? [{ name: "queue.set", args: set, queue: base.id }] : [];
    return go(steps);
  };

  const picker =
    props.mode === "new" && props.bridges.length > 1 ? (
      <Slot id="q-bridge" title="Bridge">
        <select id="q-bridge" className={`${INPUT} max-w-[16rem]`} value={bridge} onChange={(e) => setBridge(e.target.value)}>
          {props.bridges.map((b) => (
            <option key={b.id} value={b.id}>
              {b.name}
            </option>
          ))}
        </select>
      </Slot>
    ) : null;

  return (
    <Shell r={{ ...r, error: null }} offline={!!r.o && !r.o.connected} nameOf={nameOf} float className="grid">
      <QueueFormView
        mode={props.mode}
        v={v}
        set={(patch) => {
          setTyped((x) => ({ ...x, ...patch }));
          if (state.kind === "refused" || state.kind === "done") setState({ kind: "idle" });
        }}
        base={base}
        others={others}
        o={r.o}
        state={state}
        changed={changed}
        cancelHref={props.cancelHref}
        bridgePicker={picker}
        onSubmit={onSubmit}
        onDelete={() => base && go([{ name: "queue.delete", args: { queue: base.id }, queue: base.id }])}
      />
    </Shell>
  );
}
