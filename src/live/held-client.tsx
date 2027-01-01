"use client";

/**
 * The Held page in the browser: the selection (kept in this tab's sessionStorage, per workspace and person, so it lasts across
 * pages and filter changes), the bulk approval and its one Undo (src/server/bulk.ts, via /api/app/v1/requests/bulk).
 */
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { HeldView, type BulkView, type HeldData } from "@/screens/held";

import { outcomeOf, selectShown, toggle, type AskedReq, type ReqView, type Selection, type Skip } from "./held-rules";
import { COMMANDS } from "./queues-map";

const json = async (r: Response) => {
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b?.error?.message ?? b?.message ?? `${r.status} ${r.statusText}`);
  return b;
};
const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(json);

type Asked = { requests: (AskedReq & { not_before: string })[]; skipped: Skip[]; selected: number; titles: Record<string, string>; at: number };

/* the selection lives in sessionStorage; components read it as an external store (no setState in an effect) */
const listeners = new Set<() => void>();
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => listeners.delete(f);
};
const readStore = (key: string) => {
  try {
    return sessionStorage.getItem(key) ?? "{}";
  } catch {
    return "{}";
  }
};
const memory = new Map<string, string>(); // when sessionStorage is off or full, the selection lasts while the page is open

export function HeldClient({ d, store: base, user }: { d: HeldData; /** sessionStorage key of this workspace */ store: string; /** whose selection it is: nobody approves what was shown to someone else */ user: string }) {
  const store = `${base}:${user}`;
  // the tab outlives a sign-out: drop what another person selected in it
  useEffect(() => {
    try {
      for (const k of Object.keys(sessionStorage)) if (k.startsWith("torca_held_sel:") && !k.endsWith(`:${user}`)) sessionStorage.removeItem(k);
    } catch {
      /* no storage, nothing kept */
    }
  }, [user]);
  const raw = useSyncExternalStore(subscribe, () => memory.get(store) ?? readStore(store), () => "{}");
  const sel = useMemo(() => {
    try {
      return JSON.parse(raw) as Selection;
    } catch {
      return {};
    }
  }, [raw]);
  const [late, setLate] = useState(false);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [views, setViews] = useState<ReqView[]>([]);
  const [bulk, setBulk] = useState<BulkView>({ phase: "idle" });
  const [busy, setBusy] = useState(false);

  const save = useCallback(
    (s: Selection) => {
      const text = JSON.stringify(s);
      try {
        sessionStorage.setItem(store, text);
        memory.delete(store);
      } catch {
        memory.set(store, text);
      }
      listeners.forEach((f) => f());
    },
    [store],
  );

  // Undo is offered for 10 minutes after asking (the server checks it again)
  useEffect(() => {
    if (!asked) return;
    const t = setTimeout(() => setLate(true), Math.max(0, asked.at + 10 * 60_000 - Date.now()));
    return () => clearTimeout(t);
  }, [asked]);

  // follow the requests until each is answered
  const open = asked ? asked.requests.filter((r) => !views.some((v) => v.id === r.id && !["waiting", "sent"].includes(v.state))).map((r) => r.id).join(",") : "";
  useEffect(() => {
    if (!open) return;
    const t = setInterval(async () => {
      try {
        const b = await json(await fetch(`/api/app/v1/requests?ids=${open}`, { cache: "no-store" }));
        const got = (b.requests ?? []) as ReqView[];
        setViews((vs) => [...vs.filter((v) => !got.some((g) => g.id === v.id)), ...got]);
      } catch {
        /* tried again in 2 s */
      }
    }, 2000);
    return () => clearInterval(t);
  }, [open]);

  const shown: BulkView =
    bulk.phase !== "idle" || !asked
      ? bulk
      : {
          phase: "asked",
          selected: asked.selected,
          outcome: outcomeOf(asked.requests, views, asked.skipped),
          titles: asked.titles,
          undo: busy ? "busy" : late ? "no" : "can",
          command: COMMANDS.approve(asked.requests.flatMap((r) => r.tickets).join(" ") || "<id>"),
        };

  const approve = async () => {
    const list = Object.values(sel);
    if (!list.length) return;
    setBulk({ phase: "asking" });
    try {
      const r = await post("/api/app/v1/requests/bulk", { tickets: list.map((t) => ({ bridge: t.bridgeId, id: t.id, digest: t.digest })) });
      const titles = Object.fromEntries(list.map((t) => [`${t.bridgeId}/${t.id}`, t.title]));
      setAsked({ requests: r.requests, skipped: r.skipped, selected: r.selected, titles, at: Date.now() });
      setLate(false);
      setViews([]);
      // what was asked leaves the selection; a skipped ticket stays, so the person can look at it again
      const skippedKeys = new Set((r.skipped as Skip[]).map((s) => `${s.bridge_id}/${s.id}`));
      save(Object.fromEntries(Object.entries(sel).filter(([k]) => skippedKeys.has(k))));
      setBulk({ phase: "idle" });
    } catch (e) {
      setBulk({ phase: "error", text: (e as Error).message });
    }
  };

  const undo = async () => {
    if (!asked) return;
    setBusy(true);
    try {
      const r = await post("/api/app/v1/requests/bulk/undo", { ids: asked.requests.map((x) => x.id) });
      const held = (r.requests as AskedReq[]).reduce((n, x) => n + x.tickets.length, 0);
      const text = r.never_sent
        ? "Undone. Nothing was sent."
        : `Undo asked: ${held} ticket${held === 1 ? "" : "s"} to be held again${r.started.length ? `; ${r.started.length} had started` : ""}.`;
      setBulk({ phase: "undone", text, started: r.started, titles: asked.titles });
      setAsked(null);
    } catch (e) {
      setBulk({ phase: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <HeldView
      d={d}
      sel={sel}
      onToggle={(t, on) => save(toggle(sel, t, on))}
      onShown={(on) => save(selectShown(sel, d.rows, on))}
      onClear={() => save({})}
      onApprove={approve}
      bulk={shown}
      onUndo={undo}
      onCloseBulk={() => {
        setBulk({ phase: "idle" });
        setAsked(null);
      }}
    />
  );
}
