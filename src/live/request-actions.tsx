"use client";

/**
 * Buttons that ask a Bridge to change something (src/server/requests.ts): Approve or Hold · priority · move on a
 * ticket; Pause or Resume on a worker. Always in this order, at the right end of their row.
 *
 * - A button only when the Bridge takes that request and the caller may ask it; else the torca command with a copy
 *   button and one line on how to switch it on (or why this person may not).
 * - No confirm: the change shows at once as "Waiting for the Bridge", with Undo and the matching torca command.
 *   Undo within 5 s stops it before it is sent; later it asks for the reverse. An agent that has started is not
 *   stopped by Undo.
 * - The browser sends only the wish and what the page showed (digest, state, time); the server checks everything.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import type { RequestOptionsT, RequestViewT } from "@/api-schema/v1";

import { CommandCopy } from "./command-copy";
import { copyText } from "./copy-text";
import { doneLine, queueCommand } from "./queue-rules";
import { COMMANDS, UNDRAIN_COMMAND } from "./queues-map";

/* ---------- words ---------- */

const PRIORITIES = [
  ["urgent", "Urgent"],
  ["high", "High"],
  ["normal", "Normal"],
  ["low", "Low"],
] as const;

/** The torca command that does what a request asks, or null when there is no safe one. */
export function commandOf(name: string, args: Record<string, unknown>, nameOf?: (id: string) => string | null): string | null {
  if (name.startsWith("queue.")) return queueCommand(name, args, nameOf);
  const id = Number(args.ticket_id);
  switch (name) {
    case "ticket.approve":
      return COMMANDS.approve((args.tickets as { id: number }[]).map((t) => t.id).join(" "));
    case "ticket.hold":
      return COMMANDS.hold((args.ticket_ids as number[]).join(" "));
    case "ticket.set_priority":
      return COMMANDS.priorityTo(id, args.priority as string | number);
    case "ticket.move":
      return args.before ? COMMANDS.moveBefore(id, Number(args.before)) : args.to === "top" ? COMMANDS.moveTop(id) : COMMANDS.moveBottom(id);
    case "pause_host":
      return COMMANDS.pauseHost(String(args.host));
    case "resume_host":
      return COMMANDS.resumeHost(String(args.host));
    default:
      return null;
  }
}

/** One line on how to switch a request on, by the `[cloud]` setting that turns it on. */
export function switchOnLine(name: string, o: Pick<RequestOptionsT, "on">) {
  if (!o.on) return "This app sends no requests yet: its operator sets REQUEST_SIGNING_KEY.";
  if (name === "pause_host" || name === "resume_host") return "To use the button: host_actions = true in [cloud] of the Bridge's torca.toml.";
  if (name.startsWith("queue.") || name === "project.set") return "To use the buttons: queue_actions = true in [cloud] of the Bridge's torca.toml.";
  return "To use the buttons: ticket_actions = true in [cloud] of the Bridge's torca.toml.";
}

const CODE_WORDS: Record<string, string> = {
  changed: "This ticket changed while you were looking at it.",
  expired: "It came too late or too early for the Bridge; nothing changed.",
  bad_signature: "The Bridge does not trust this app's key. Run torca web connect on it again.",
  wrong_bridge: "The Bridge has started afresh since. Ask again.",
  unknown_request: "The Bridge does not take this request any more.",
  scope_not_accepted: "The Bridge does not accept requests on tickets ([cloud] accept).",
  replay: "The Bridge had seen this request before.",
};

/** The state of a request in plain words. `offlineUntil`: the Bridge is not connected and the request lapses then. */
export function stateLine(v: Pick<RequestViewT, "state" | "code" | "reason" | "expires_at" | "name"> & { result?: RequestViewT["result"] }, offline: boolean, nameOf?: (id: string) => string | null): { tone: "wait" | "ok" | "bad"; text: string } {
  const until = new Date(v.expires_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  switch (v.state) {
    case "waiting":
    case "sent":
      return offline
        ? { tone: "wait", text: `The Bridge is offline. The request waits until ${until}, then lapses.` }
        : { tone: "wait", text: "Waiting for the Bridge…" };
    case "done":
      return { tone: "ok", text: (v.name.startsWith("queue.") && doneLine(v.name, v.result ?? null, nameOf)) || "Done." };
    case "refused":
      // the Bridge's own sentence first
      return { tone: "bad", text: `Not done: ${v.reason || (v.code === "changed" && v.name.startsWith("queue.") ? "This queue changed while you were looking at it." : v.code === "changed" && v.name === "project.set" ? "This project changed while you were looking at it." : CODE_WORDS[v.code ?? ""]) || "the Bridge refused it."}` };
    case "failed":
      return { tone: "bad", text: `Failed on the Bridge${v.reason ? `: ${v.reason}` : "."} Nothing else was tried.` };
    case "unknown":
      return { tone: "bad", text: "The Bridge stopped while it ran; it is not run again. Look at the ticket." };
    case "expired":
      return { tone: "bad", text: "The Bridge did not answer in time, or no longer takes this. Look again before you repeat it." };
    case "undone":
      return { tone: "ok", text: "Undone. It was never sent." };
  }
}

/* ---------- small parts ---------- */

export const BTN =
  "inline-flex min-h-7 items-center justify-center rounded-[7px] bg-surface px-2.5 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken disabled:cursor-not-allowed disabled:bg-sunken disabled:text-ink-3 pointer-coarse:min-h-11";

export function Act({ children, onClick, disabled, why, label }: { children: ReactNode; onClick?: () => void; disabled?: boolean; why?: string; label?: string }) {
  return (
    <button type="button" className={BTN} onClick={onClick} disabled={disabled} title={why} aria-label={label}>
      {children}
    </button>
  );
}

/** The action slot of a list row that has no button: a dash, and why on hover. */
export function NoRowAction({ why }: { why: string }) {
  return (
    <span className="text-[13px] text-ink-3" title={why}>
      —
    </span>
  );
}

/** A request that cannot be a button here: the command to run instead, and why. */
export function Instead({ label, cmd, line }: { label: string; cmd: string | null; line: string }) {
  return (
    <div className="grid gap-1">
      {cmd && <CommandCopy label={label} cmd={cmd} />}
      <p className="text-[12.5px] text-ink-small">{line}</p>
    </div>
  );
}

/* ---------- the ticket's buttons (pure: stories render this) ---------- */

export type TicketFacts = { id: number; state: string; digest: string | null; textShared: boolean; ahead?: number | null };
export type Ask = (name: string, args: Record<string, unknown>, command: string | null) => void;

export function TicketActionBar({ t, o, busy, ask }: { t: TicketFacts; o: RequestOptionsT | null; busy?: boolean; ask: Ask }) {
  if (!o) return null;
  const can = (n: string) => o.may.includes(n);
  const held = t.state === "held";
  const ready = t.state === "ready" || t.state === "retry";
  const approve = held;
  const name = approve ? "ticket.approve" : "ticket.hold";
  const cmdA = approve ? COMMANDS.approve(t.id) : COMMANDS.hold(t.id);
  const digestOk = !!t.digest && /^[0-9a-f]{64}$/.test(t.digest);
  const any = can("ticket.approve") || can("ticket.hold") || can("ticket.set_priority") || can("ticket.move");
  if (!any) {
    return <Instead label={approve ? `Approve #${t.id}` : `Hold #${t.id}`} cmd={cmdA} line={switchOnLine(name, o)} />;
  }
  return (
    <div className="grid justify-items-end gap-1.5">
      <div className="flex flex-wrap items-center justify-end gap-1.5" role="group" aria-label={`Change #${t.id}`}>
        {o.bridge_name && <span className="basis-full text-right text-[12.5px] text-ink-small">on Bridge {o.bridge_name}</span>}
        {(held || ready) && can(name) && (
          <Act
            disabled={busy || (approve && !digestOk)}
            why={approve && !digestOk ? "This page does not have the ticket's latest text yet. It loads by itself; or use the command." : undefined}
            onClick={() => ask(name, approve ? { tickets: [{ id: t.id, digest: t.digest }] } : { ticket_ids: [t.id] }, cmdA)}
          >
            {approve ? "Approve" : "Hold"}
          </Act>
        )}
        {can("ticket.set_priority") && (held || ready) && (
          <label className="inline-flex items-center gap-1 text-[13px] text-ink-2">
            <span className="sr-only">Priority</span>
            <select
              className={`${BTN} pr-1`}
              disabled={busy}
              defaultValue=""
              onChange={(e) => {
                const p = e.target.value;
                e.target.value = "";
                if (p) ask("ticket.set_priority", { ticket_id: t.id, priority: p }, COMMANDS.priorityTo(t.id, p));
              }}
            >
              <option value="">Priority…</option>
              {PRIORITIES.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        )}
        {can("ticket.move") && (held || ready) && (
          <>
            <Act disabled={busy} label={`Move #${t.id} to the top`} onClick={() => ask("ticket.move", { ticket_id: t.id, to: "top" }, COMMANDS.moveTop(t.id))}>
              Top
            </Act>
            {t.ahead ? (
              <Act disabled={busy} label={`Move #${t.id} up, before #${t.ahead}`} onClick={() => ask("ticket.move", { ticket_id: t.id, before: t.ahead }, COMMANDS.moveBefore(t.id, t.ahead!))}>
                Up
              </Act>
            ) : null}
            <Act disabled={busy} label={`Move #${t.id} to the bottom of its priority`} onClick={() => ask("ticket.move", { ticket_id: t.id, to: "bottom" }, COMMANDS.moveBottom(t.id))}>
              Bottom
            </Act>
          </>
        )}
      </div>
      {approve && can("ticket.approve") && <p className="text-right text-[12.5px] text-ink-small">Approve starts an agent on the text below. Read it first.</p>}
      {approve && !t.textShared && (
        <div className="w-full">
          <Instead label={`Approve #${t.id}`} cmd={cmdA} line="This Bridge does not share ticket texts, so there is nothing to read here before approving. Read it where torca runs." />
        </div>
      )}
      {!held && !ready && <p className="text-right text-[12.5px] text-ink-small">Only a held or ready ticket can be approved, held or moved.</p>}
    </div>
  );
}

/* ---------- the worker's buttons ---------- */

/** `row`: in a list row there is room for the button only; its hint shows on hover, and the side panel has the command. */
export function HostActionBar({ host, paused, o, busy, ask, row }: { host: string; paused: boolean; o: RequestOptionsT | null; busy?: boolean; ask: Ask; row?: boolean }) {
  if (!o) return null;
  const name = paused ? "resume_host" : "pause_host";
  const cmd = paused ? COMMANDS.resumeHost(host) : COMMANDS.pauseHost(host);
  const label = paused ? "Resume" : "Pause";
  const hint = paused ? "Lets it start new work again." : "No new work starts there; running jobs go on.";
  if (row) {
    if (!o.on || !o.takes.includes(name)) return <NoRowAction why="Open the machine for the command." />;
    const may = o.may.includes(name);
    return (
      <Act disabled={busy || !may} why={may ? hint : "Only an admin can pause or resume a worker."} label={`${label} ${host}`} onClick={() => ask(name, { host }, cmd)}>
        {label}
      </Act>
    );
  }
  if (!o.on || !o.takes.includes(name)) return <Instead label={`${label} ${host}`} cmd={cmd} line={switchOnLine(name, o)} />;
  if (!o.may.includes(name))
    return (
      <div className="grid justify-items-end gap-1">
        <Act disabled why="Only an admin can pause or resume a worker.">
          {label}
        </Act>
        <p className="text-right text-[12.5px] text-ink-small">Only an admin can pause or resume a worker.</p>
      </div>
    );
  return (
    <div className="grid justify-items-end gap-1">
      {o.bridge_name && <span className="text-[12.5px] text-ink-small">on Bridge {o.bridge_name}</span>}
      <Act disabled={busy} onClick={() => ask(name, { host }, cmd)}>
        {label}
      </Act>
      <p className="text-right text-[12.5px] text-ink-small">{hint}</p>
    </div>
  );
}

/* ---------- the toast ---------- */

export type Pending = { view: RequestViewT; /** null: no safe command for it */ command: string | null; /** its name when the workspace has several Bridges */ bridge?: string | null; agentStarts?: boolean; /** an Undo of several requests is one toast: all of them, in order */ steps?: RequestViewT[] };

/** What a toast of several requests says: the first that went wrong, else the first still open, else the last. */
export function groupView(steps: RequestViewT[]): RequestViewT {
  const open = (v: RequestViewT) => v.state === "waiting" || v.state === "sent";
  return steps.find((v) => !open(v) && v.state !== "done") ?? steps.find(open) ?? steps[steps.length - 1];
}

export function RequestToast({ p, offline, onUndo, onClose, undoing, nameOf }: { p: Pending; offline: boolean; onUndo?: () => void; onClose: () => void; undoing?: boolean; /** a queue's name by id, for the toast's sentence */ nameOf?: (id: string) => string | null }) {
  const s = stateLine(p.view, offline, nameOf);
  const final = !["waiting", "sent"].includes(p.view.state);
  // a pause that is set is lifted by Resume only (src/server/requests.ts, NO_UNDO_ONCE_DONE)
  const isPause = p.view.name === "pause_host" || p.view.name === "queue.pause";
  const canUndo = p.view.state === "waiting" || (p.view.state === "done" && (p.steps?.length ?? 1) === 1 && !isPause);
  const [said, setSaid] = useState<string | null>(null);
  const command = p.command;
  return (
    <div role="status" aria-live="polite" className="grid w-full max-w-[26rem] min-w-0 grid-cols-[minmax(0,1fr)] gap-1.5 rounded-[10px] bg-surface p-3 text-[13px] shadow-[0_4px_16px_rgba(20,30,50,.16),inset_0_0_0_1px_var(--color-line)]">
      <div className="flex items-start justify-between gap-2">
        <p className={s.tone === "bad" ? "text-wrong" : s.tone === "ok" ? "text-good" : "text-ink"}>
          {s.tone === "wait" ? "◌ " : s.tone === "ok" ? "✓ " : "! "}
          {s.text}
          {p.bridge && <span className="text-ink-2"> · Bridge {p.bridge}</span>}
        </p>
        <button type="button" className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-[6px] text-ink-2 hover:bg-sunken pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {canUndo && onUndo && (
          <button type="button" className={BTN} disabled={undoing} onClick={onUndo}>
            Undo
          </button>
        )}
        {command && (
          <>
            <code className="min-w-0 flex-1 truncate rounded-[6px] bg-sunken px-2 py-1 font-mono text-[12.5px]" title={command}>
              {command}
            </code>
            <button type="button" className={BTN} onClick={async () => setSaid((await copyText(command)) ? "Copied" : "Select and press Ctrl+C")} aria-label={`Copy: ${command}`}>
              {said ?? "Copy"}
            </button>
          </>
        )}
      </div>
      {p.agentStarts && !final && <p className="text-[12.5px] text-ink-small">Undo puts the ticket back on hold; an agent that has started already is not stopped.</p>}
      {p.view.state === "waiting" && <p className="text-[12.5px] text-ink-small">Undo within 5 seconds and it is never sent.</p>}
      {isPause && p.view.state === "done" && <p className="text-[12.5px] text-ink-small">Resume lifts it, with every other pause of the same {p.view.name === "pause_host" ? "worker" : "queue"}.</p>}
      {canUndo && onUndo && p.view.state === "done" && <p className="text-[12.5px] text-ink-small">Undo works for 10 minutes, while nobody has changed it again.</p>}
    </div>
  );
}

/* ---------- wiring ---------- */

const json = async (r: Response) => {
  const b = await r.json().catch(() => null);
  if (!r.ok) throw new Error(b?.error?.message ?? `${r.status} ${r.statusText}`);
  return b;
};

const waitingView = (id: string, name: string, bridge: string, expires: string, notBefore: string | null, undoes: string | null): RequestViewT => ({
  id, name, bridge_id: bridge, state: "waiting", created_at: new Date().toISOString(), not_before: notBefore, expires_at: expires, finished_at: null, code: null, reason: null, result: null, undoes,
});
/** at most this many toasts at once; the oldest final one goes first */
const TOASTS = 4;

/**
 * The options of one Bridge (every 30 s), the caller's open requests (every 2 s until final), ask and undo. Several
 * requests can be open at once (a queue's settings and its projects are two): each has its own toast and Undo.
 * `ask` answers the new request's id, or why it was refused here.
 */
export function useRequests(bridgeId: string | null, nameOf?: (id: string) => string | null) {
  const [o, setO] = useState<RequestOptionsT | null>(null);
  const [pendings, setPendings] = useState<Pending[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    if (!bridgeId) return;
    let t: ReturnType<typeof setTimeout>;
    const load = () =>
      fetch(`/api/app/v1/requests?bridge=${encodeURIComponent(bridgeId)}`, { cache: "no-store" })
        .then(json)
        .then((b) => live.current && setO(b))
        .catch(() => live.current && setO(null))
        .finally(() => (t = setTimeout(load, 30_000)));
    load();
    return () => {
      live.current = false;
      clearTimeout(t);
    };
  }, [bridgeId]);
  const openIds = pendings.flatMap((p) => p.steps ?? [p.view]).filter((v) => ["waiting", "sent"].includes(v.state)).map((v) => v.id).join(",");
  useEffect(() => {
    if (!openIds) return;
    const t = setInterval(async () => {
      try {
        const b = await json(await fetch(`/api/app/v1/requests?ids=${openIds}`, { cache: "no-store" }));
        const got = new Map(((b.requests ?? []) as RequestViewT[]).map((v) => [v.id, v]));
        setPendings((ps) =>
          ps.map((p) => {
            if (!p.steps) return got.has(p.view.id) ? { ...p, view: got.get(p.view.id)! } : p;
            const steps = p.steps.map((v) => got.get(v.id) ?? v);
            return { ...p, steps, view: groupView(steps) };
          }),
        );
      } catch {
        /* tried again in 2 s */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [openIds]);
  const add = (ps: Pending[], more: Pending[]) => {
    const all = [...ps, ...more];
    while (all.length > TOASTS) {
      const i = all.findIndex((p) => !["waiting", "sent"].includes(p.view.state));
      all.splice(i >= 0 ? i : 0, 1);
    }
    return all;
  };
  const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json);
  const ask = useCallback(async (body: Record<string, unknown>, command: string | null, agentStarts: boolean): Promise<string | { error: string }> => {
    setBusy(true);
    setError(null);
    try {
      const r = await post("/api/app/v1/requests", body);
      setPendings((ps) => add(ps, [{ command, agentStarts, view: waitingView(r.id, r.name, String(body.bridge), r.expires_at, r.not_before, null) }]));
      return r.id as string;
    } catch (e) {
      setError((e as Error).message);
      return { error: (e as Error).message };
    } finally {
      setBusy(false);
    }
  }, []);
  const undo = useCallback(
    async (id: string, digests?: Record<string, string>) => {
      const p = pendings.find((x) => x.view.id === id);
      if (!p) return;
      setBusy(true);
      setError(null);
      try {
        const r = await post(`/api/app/v1/requests/${id}/undo`, { digests });
        if (r.undone) setPendings((ps) => ps.map((x) => (x.view.id === id ? { ...x, view: { ...x.view, state: "undone" } } : x)));
        else if (r.requests?.length) {
          const steps: { id: string; name: string; args: Record<string, unknown> }[] = r.steps ?? [{ id: r.requests[0], ...r.asked }];
          const views = steps.map((st) => waitingView(st.id, st.name, p.view.bridge_id, r.expires_at, null, id));
          const commands = steps.map((st) => commandOf(st.name, st.args, nameOf));
          const next: Pending = { command: commands.every(Boolean) ? commands.join(" && ") : null, agentStarts: steps.some((st) => st.name === "ticket.approve"), view: groupView(views), ...(views.length > 1 ? { steps: views } : {}) };
          setPendings((ps) => add(ps.filter((x) => x.view.id !== id), [next]));
        }
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [pendings, nameOf],
  );
  const close = useCallback((id: string) => setPendings((ps) => ps.filter((x) => x.view.id !== id)), []);
  return { o, pendings, pending: pendings[pendings.length - 1] ?? null, error, setError, busy, ask, undo, close };
}

/** The buttons, then any error, then one toast per open request. `float`: the toasts stand at the foot of the window. */
export function Shell({ children, r, offline, digests, float, nameOf, className = "mt-3 grid justify-items-end gap-2" }: { children: ReactNode; r: ReturnType<typeof useRequests>; offline: boolean; digests?: Record<string, string>; float?: boolean; nameOf?: (id: string) => string | null; className?: string }) {
  return (
    <div className={className}>
      {children}
      {r.error && (
        <p role="alert" className="text-right text-[13px] text-wrong">
          {r.error}
        </p>
      )}
      {r.pendings.length > 0 && (
        <div className={float ? "fixed right-3 bottom-3 left-3 z-40 grid justify-items-end gap-2 sm:left-auto" : "grid w-full justify-items-end gap-2"}>
          {r.pendings.map((p) => (
            <RequestToast key={p.view.id} p={{ ...p, bridge: r.o?.bridge_name }} offline={offline} undoing={r.busy} nameOf={nameOf} onUndo={() => r.undo(p.view.id, digests)} onClose={() => r.close(p.view.id)} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * A draining worker: no Resume button, because Resume lifts a pause and cannot end a drain. The drain is ended on the
 * machine, so the command is shown with a copy button. (Pure: stories render this.)
 */
export function DrainEnd({ host }: { host: string }) {
  return (
    <div className="grid gap-1">
      <CommandCopy label={`End the drain of ${host}`} cmd={UNDRAIN_COMMAND} />
      <p className="text-[12.5px] text-ink-small">Run this on {host} itself; Resume cannot end a drain.</p>
    </div>
  );
}
