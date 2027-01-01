"use client";

/**
 * The one action bar of a ticket, a machine and a queue, at the right end of a row and of the panel's top line
 * (docs/ui-rules.md, "One action bar"). It keeps what the separate bars did, exactly: the same requests with the same
 * arguments, the same Undo window, the same toasts, the same commands shown instead when a request cannot be a button.
 *
 * - `ActionBarView` is pure (stories render it): which buttons, from the record and what the Bridge takes.
 * - `ActionBar` is the live one: it reads what this person may ask (`useRequests`), asks, and shows the toasts.
 */
import { useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";

import type { HostT, RequestOptionsT, TicketDetailT } from "@/api-schema/v1";

import { QueuePauseBar, type QueueLite } from "./queue-actions";
import { DrainEnd, HostActionBar, NoRowAction, Shell, TicketActionBar, useRequests, type Ask, type TicketFacts } from "./request-actions";

export type ActionTarget =
  | { kind: "ticket"; t: TicketFacts; bridge?: string }
  | { kind: "machine"; host: string; paused: boolean; row?: boolean }
  | { kind: "queue"; q: QueueLite; /** in a list row: the button only */ row?: boolean };

/** The buttons of a record, as the page shows it. Pure. */
export function ActionBarView({ target, o, busy, ask }: { target: ActionTarget; o: RequestOptionsT | null; busy?: boolean; ask: Ask }) {
  switch (target.kind) {
    case "ticket":
      return <TicketActionBar t={target.t} o={o} busy={busy} ask={ask} />;
    case "machine":
      return <HostActionBar host={target.host} paused={target.paused} row={target.row} o={o} busy={busy} ask={ask} />;
    case "queue":
      return <QueuePauseBar q={target.q} o={o} busy={busy} ask={ask} row={target.row} />;
  }
}

type Live =
  | { kind: "ticket"; d: TicketDetailT; /** the ticket just before this one in its line, when the page knows it */ ahead?: number | null }
  | { kind: "machine"; h: Pick<HostT, "name" | "bridge_id" | "status" | "draining">; row?: boolean }
  | { kind: "queue"; q: QueueLite; names?: Record<string, string>; row?: boolean };

/** The live bar. Toasts of a queue stand at the foot of the window, so a row keeps its height. */
export function ActionBar(p: Live) {
  const queue = p.kind === "queue" ? p : null;
  const names = queue?.names;
  const qid = queue?.q.id;
  const qname = queue?.q.name ?? null;
  const nameOf = useCallback((id: string) => names?.[id] ?? (id === qid ? qname : null), [names, qid, qname]);
  const bridge = p.kind === "ticket" ? (p.d.shown?.bridge_id ?? null) : p.kind === "machine" ? p.h.bridge_id : p.q.bridgeId;
  const r = useRequests(bridge, queue ? nameOf : undefined);
  const router = useRouter();
  // a queue's page and rows read again when a request of theirs is done
  const done = queue ? r.pendings.filter((x) => x.view.state === "done").map((x) => x.view.id).join(",") : "";
  useEffect(() => {
    if (done) router.refresh();
  }, [done, router]);

  const offline = !!r.o && !r.o.connected;
  switch (p.kind) {
    case "ticket": {
      const shown = p.d.shown;
      if (!shown) return null;
      const t: TicketFacts = { id: p.d.ticket.id, state: shown.state, digest: shown.digest, textShared: p.d.text_shared, ahead: p.ahead };
      return (
        <Shell r={r} offline={offline} digests={shown.digest ? { [String(t.id)]: shown.digest } : undefined} className="grid justify-items-end gap-2">
          <ActionBarView
            target={{ kind: "ticket", t }}
            o={r.o}
            busy={r.busy}
            ask={(name, args, command) => r.ask({ bridge: shown.bridge_id, name, args, shown: { state: shown.state, changed_at: shown.changed_at } }, command, name === "ticket.approve")}
          />
        </Shell>
      );
    }
    case "machine":
      // a draining worker: Resume cannot end a drain, so the command is shown with a copy button
      if (p.h.draining) return p.row ? <NoRowAction why="Draining: open the machine for the command that ends it." /> : <DrainEnd host={p.h.name} />;
      return (
        <Shell r={r} offline={offline} float={p.row} className="grid justify-items-end gap-2">
          <ActionBarView target={{ kind: "machine", host: p.h.name, paused: p.h.status === "paused", row: p.row }} o={r.o} busy={r.busy} ask={(name, args, command) => r.ask({ bridge: p.h.bridge_id, name, args }, command, false)} />
        </Shell>
      );
    case "queue":
      return (
        <Shell r={r} offline={offline} float nameOf={nameOf} className="flex justify-end">
          <ActionBarView target={{ kind: "queue", q: p.q, row: p.row }} o={r.o} busy={r.busy} ask={(name, args, command) => r.ask({ bridge: p.q.bridgeId, name, args, shown: { changed_at: p.q.changedAt } }, command, false)} />
        </Shell>
      );
  }
}
