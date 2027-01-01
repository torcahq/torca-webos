"use client";

/**
 * "Click looks, key goes": clicking a record opens it in a side panel; the record's key at the top of the panel goes
 * to its full page. The open record lives in the URL (?open=ticket-126, run-<job key>, host-<name>), so Back closes
 * the panel, refresh keeps it and a shared link shows it. One panel layout for every kind of record:
 * key and status · title · facts · latest · full page. Kinds: ticket, run, host, bridge (?open=bridge-<id>), group and release (?open=group-<key>, key URL-encoded). Reads the app API (/api/app/v1), refreshed every 5 s.
 */
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

import type { BridgeT, GroupListT, HostT, ProjectDetailT, QueueSummaryT, RunDetailT, TicketDetailT, TicketListT, TicketQueueT, TicketSetT } from "@/api-schema/v1";
import { Facts, Meter, StageTrack, When } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";

import { sourceFacts } from "./facts";
import { HostDetails } from "./host-panel";
import { COUNT_NOTE, doneText, dur, findHost, parseSetId, prNo, setId, stageOf, usdOf, word } from "./format";
import { ConsoleView } from "./console-view";
import { consoleRun } from "./run-states";
import { DescriptionBody, SummaryBody } from "./ticket-text";
import { aboutWhen } from "./queues-map";
import { statusWord } from "./queue-limits";
import { QueuePanelBody } from "@/screens/queue-progress";
import { countsOf, needsOf } from "./queue-progress";
import { ActionBar } from "./action-bar";
import { ProjectBody } from "@/screens/projects";
import { parseOpen, peekValue, type PeekKind } from "./open-value";

export { peekValue, type PeekKind };
const parse = parseOpen;

/** The current URL with `open` set (or removed). Keeps every other query value: project, range, filters. */
function useOpenHref() {
  const path = usePathname();
  const params = useSearchParams();
  return useCallback(
    (open: string | null) => {
      const q = new URLSearchParams(params.toString());
      if (open) q.set("open", open);
      else q.delete("open");
      const s = q.toString();
      return s ? `${path}?${s}` : path;
    },
    [path, params],
  );
}

/** A record that opens in the side panel. Use for every record link inside the app (list rows, cards, chips). */
export function PeekLink({
  kind,
  id,
  children,
  className,
  title,
  label,
  style,
}: {
  kind: PeekKind;
  id: string | number;
  children: ReactNode;
  className?: string;
  title?: string;
  label?: string;
  style?: CSSProperties;
}) {
  const href = useOpenHref();
  const open = useSearchParams().get("open");
  const v = peekValue(kind, id);
  // Opening the first record adds a history entry (Back closes the panel); moving to another record replaces it.
  return (
    <Link href={href(v)} replace={Boolean(open)} scroll={false} data-peek={v} aria-current={open === v ? "true" : undefined} className={className} title={title} aria-label={label} style={style}>
      {children}
    </Link>
  );
}

/** The same inside an SVG (map nodes): an SVG <a> that navigates on the client. */
export function PeekSvgLink({ kind, id, children, label }: { kind: PeekKind; id: string | number; children: ReactNode; label?: string }) {
  const href = useOpenHref();
  const router = useRouter();
  const open = useSearchParams().get("open");
  const v = peekValue(kind, id);
  const go = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    if (open) router.replace(href(v), { scroll: false });
    else router.push(href(v), { scroll: false });
  };
  return (
    <a href={href(v)} onClick={go} data-peek={v} aria-label={label} className="group cursor-pointer focus-visible:outline-2 focus-visible:outline-accent">
      {children}
    </a>
  );
}

/* ---------- the panel ---------- */

type Loaded = { kind: "ticket"; d: TicketDetailT } | { kind: "run"; d: RunDetailT; ticket: TicketDetailT | null } | { kind: "host"; d: HostT; runs: RunDetailT["run"][] } | { kind: "bridge"; d: BridgeT } | { kind: "set"; of: "group" | "release"; sets: TicketSetT[]; tickets: TicketListT["tickets"]; total: number } | { kind: "queue"; d: TicketQueueT; summary: QueueSummaryT } | { kind: "project"; d: ProjectDetailT } | { kind: "missing" } | { kind: "error"; msg: string };

async function load(kind: PeekKind, id: string, project: string | undefined, signal: AbortSignal): Promise<Loaded> {
  const get = async (url: string) => {
    const r = await fetch(url, { signal, cache: "no-store" });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
    return r.json();
  };
  try {
    if (kind === "ticket") {
      const d = await get(`/api/app/v1/tickets/${encodeURIComponent(id)}`);
      return d ? { kind, d } : { kind: "missing" };
    }
    if (kind === "run") {
      const d = await get(`/api/app/v1/runs/${encodeURIComponent(id)}`);
      if (!d) return { kind: "missing" };
      // a run opens inside its ticket's panel: the ticket is read too
      const tid = (d as RunDetailT).run.ticket_id;
      const ticket = tid !== null ? ((await get(`/api/app/v1/tickets/${tid}`)) as TicketDetailT | null) : null;
      return { kind, d, ticket };
    }
    if (kind === "group" || kind === "release") {
      const { key, bridgeId } = parseSetId(id);
      const q = new URLSearchParams({ kind, key });
      if (project) q.set("project", project);
      if (bridgeId) q.set("bridge", bridgeId);
      const sets = ((await get(`/api/app/v1/groups?${q}`)) as GroupListT | null)?.groups ?? [];
      if (!sets.length) return { kind: "missing" };
      // the latest: its tickets, newest change first; one Bridge's when the key is on several
      const t = new URLSearchParams({ [kind]: key, limit: "8" });
      if (project) t.set("project", project);
      const one = sets.length === 1 ? sets[0].bridge_id : bridgeId;
      if (one) t.set("bridge", one);
      const list = sets.length === 1 || bridgeId ? ((await get(`/api/app/v1/tickets?${t}`)) as TicketListT | null) : null;
      return { kind: "set", of: kind, sets, tickets: list?.tickets ?? [], total: list?.total ?? 0 };
    }
    if (kind === "project") {
      const d = (await get(`/api/app/v1/projects/${encodeURIComponent(id)}`)) as ProjectDetailT | null;
      return d ? { kind, d } : { kind: "missing" };
    }
    if (kind === "queue") {
      const r = (await get(`/api/app/v1/queues/${encodeURIComponent(id)}`)) as { queue: TicketQueueT; summary: QueueSummaryT } | null;
      return r ? { kind, d: r.queue, summary: r.summary } : { kind: "missing" };
    }
    if (kind === "bridge") {
      const d = (await get("/api/app/v1/bridges"))?.bridges?.find((b: BridgeT) => b.id === id);
      return d ? { kind, d } : { kind: "missing" };
    }
    // the host's own latest runs, asked of the database (not picked out of the latest runs of every host)
    // `name` or `name@<Bridge id>`: the Bridge only when two Bridges have a worker of that name
    const { key: name, bridgeId } = parseSetId(id);
    const q = new URLSearchParams({ host: name, limit: "10" });
    if (bridgeId) q.set("bridge", bridgeId);
    const [hosts, runs] = await Promise.all([get("/api/app/v1/hosts"), get(`/api/app/v1/runs?${q}`)]);
    const h = findHost((hosts?.hosts ?? []) as HostT[], id);
    if (!h) return { kind: "missing" };
    return { kind, d: h, runs: (runs?.runs ?? []) as RunDetailT["run"][] };
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    return { kind: "error", msg: (e as Error).message };
  }
}

const EVERY_MS = 5000;

export function PeekPanel({ project }: { project?: string }) {
  const params = useSearchParams();
  const router = useRouter();
  const href = useOpenHref();
  const raw = params.get("open");
  const open = parse(raw);
  const [data, setData] = useState<{ key: string; v: Loaded } | null>(null);
  const heading = useRef<HTMLAnchorElement>(null);
  const [now, setNow] = useState(() => new Date().toISOString());

  const close = useCallback(() => {
    router.push(href(null), { scroll: false });
    // focus goes back to the row that opened the panel
    if (raw) setTimeout(() => document.querySelector<HTMLElement>(`[data-peek="${CSS.escape(raw)}"]`)?.focus(), 50);
  }, [router, href, raw]);

  // load, then refresh while the tab is visible
  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const v = await load(open.kind, open.id, project, ctrl.signal);
        setData({ key: raw!, v });
        setNow(new Date().toISOString());
      } catch {
        return; // aborted: the panel closed or moved on
      }
      timer = setTimeout(function again() {
        if (document.visibilityState === "visible") void tick();
        else timer = setTimeout(again, EVERY_MS);
      }, EVERY_MS);
    };
    void tick();
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
    // open.kind/open.id are derived from raw
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, project]);

  useEffect(() => {
    if (!open) return;
    heading.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [raw, close]);

  if (!open) return null;
  const v = data?.key === raw ? data.v : null;
  const keep = (p: string) => (project ? `${p}${p.includes("?") ? "&" : "?"}project=${encodeURIComponent(project)}` : p);
  // a run is shown inside its ticket's panel; the key is the run's, the full page is the ticket's
  const runTicket = v?.kind === "run" ? v.ticket : null;
  const full =
    open.kind === "ticket"
      ? keep(`/tickets/${open.id}`)
      : open.kind === "run"
        ? runTicket ? keep(`/tickets/${runTicket.ticket.id}`) : "/tickets"
        : open.kind === "bridge"
          ? keep(`/settings/bridges/${encodeURIComponent(open.id)}`)
          : open.kind === "group" || open.kind === "release"
            ? keep(setPage(open.kind, open.id))
            : open.kind === "project"
              ? `/tickets?project=${encodeURIComponent(parseSetId(open.id).key)}`
              : open.kind === "queue"
              ? `/queues/${encodeURIComponent(v?.kind === "queue" ? v.d.page : open.id)}`
              : keep(`/machines?open=host-${open.id}`);
  const key =
    open.kind === "ticket"
      ? `#${open.id}`
      : open.kind === "run"
        ? runKey(open.id)
        : open.kind === "bridge"
          ? v?.kind === "bridge" ? `Bridge ${v.d.name}` : "Bridge"
          : open.kind === "group" || open.kind === "release"
            ? parseSetId(open.id).key
            : open.kind === "host"
              ? parseSetId(open.id).key
              : open.kind === "queue" && v?.kind === "queue"
                ? v.d.name
                : open.kind === "project"
                  ? `Repository ${parseSetId(open.id).key}`
                : open.id;
  const status =
    v?.kind === "ticket"
      ? word(v.d.ticket.state)
      : v?.kind === "run"
        ? word(v.d.run.state)
        : v?.kind === "host"
          ? v.d.status
          : v?.kind === "bridge"
            ? v.d.status === "never" ? "never seen" : v.d.status
            : v?.kind === "queue"
              ? statusWord({ paused: v.d.paused, running: v.d.running, ready: v.d.ready, maxRunning: v.d.max_running, deletedAt: v.d.deleted_at, closedAt: v.d.closed_at, needsAttention: v.d.needs_attention })
              : undefined; // a group or release has no status of its own: its progress is the title
  const title =
    v?.kind === "ticket"
      ? v.d.ticket.title
      : v?.kind === "run"
        ? (runTicket?.ticket.title ?? v.d.run.title ?? "—")
        : v?.kind === "host"
          ? `${v.d.slots_used} of ${v.d.slots_limit} slots in use`
          : v?.kind === "bridge"
            ? v.d.token_prefix ? `Token ${v.d.token_prefix}…` : "No live token"
            : v?.kind === "set"
              ? v.sets.length === 1 ? `${open.kind === "group" ? "Group" : "Release"} · ${doneText(v.sets[0].done, v.sets[0].tickets)}` : `${open.kind === "group" ? "Group" : "Release"} on ${v.sets.length} Bridges`
              : v?.kind === "queue"
                ? (v.summary.about ?? "No ticket yet")
                : v?.kind === "project"
                  ? `${v.d.project.queue ? `Queue ${v.d.project.queue.name ?? v.d.project.queue.id}` : "No queue sent"} · share ${v.d.project.weight ?? "—"}`
                : "";

  return (
    <aside
      role="dialog"
      aria-label={`${open.kind} ${key}`}
      className="fixed inset-x-0 top-14 bottom-0 z-20 flex flex-col bg-surface shadow-[0_0_0_1px_var(--color-line),-12px_0_32px_rgba(16,24,40,0.10)] sm:left-auto sm:w-[30rem] sm:max-w-[calc(100vw-1rem)]"
    >
      {/* slot 1: key (goes to the full page) · status · open · close */}
      <div className="flex min-h-12 items-center gap-2 border-b border-rule px-4">
        <button type="button" onClick={close} className="-ml-2 inline-flex size-11 items-center justify-center rounded-[7px] text-ink-2 hover:bg-sunken sm:hidden" aria-label="Back to the list">
          ←
        </button>
        <Link ref={heading} href={full} className="num min-w-0 truncate text-[15px] font-semibold text-accent hover:underline" title="Open the full page">
          {key}
        </Link>
        {status && <StatusBadge word={status} />}
        {v?.kind === "ticket" && v.d.ticket.pr_state && <span className="min-w-0 truncate text-[13px] text-ink-2">PR {v.d.ticket.pr_state}</span>}
        <span className="ml-auto flex items-center gap-1">
          <Link href={full} className="inline-flex min-h-8 items-center rounded-[7px] px-2.5 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
            Open ↗
          </Link>
          <button type="button" onClick={close} className="hidden size-8 items-center justify-center rounded-[7px] text-ink-2 hover:bg-sunken sm:inline-flex" aria-label="Close (Esc)" title="Close (Esc)">
            ×
          </button>
        </span>
      </div>
      {/* the record's actions: one bar, at the right end, under the key (the same bar as in a row) */}
      {(v?.kind === "ticket" || runTicket) && (
        <div className="flex justify-end border-b border-rule px-4 py-2">
          <ActionBar kind="ticket" d={(v?.kind === "ticket" ? v.d : runTicket)!} />
        </div>
      )}
      {v?.kind === "host" && (
        <div className="flex justify-end border-b border-rule px-4 py-2">
          <ActionBar kind="machine" h={v.d} />
        </div>
      )}
      {v?.kind === "queue" && (
        <div className="flex flex-wrap items-center justify-end gap-2 border-b border-rule px-4 py-2">
          {!v.d.deleted_at && !v.d.closed_at && (
            <Link href={`/queues/${encodeURIComponent(v.d.page)}?tab=settings`} className="inline-flex min-h-7 items-center rounded-[7px] px-3 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
              Queue settings
            </Link>
          )}
          <ActionBar kind="queue" q={{ id: v.d.id, name: v.d.name, bridgeId: v.d.bridge_id, paused: v.d.paused, deletedAt: v.d.deleted_at, closedAt: v.d.closed_at, changedAt: v.d.changed_at }} />
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
        {/* slot 2: title */}
        <h2 className="mb-3 line-clamp-3 text-[16px] leading-snug font-semibold" title={title}>
          {v ? title || "—" : <span className="text-ink-3">Loading…</span>}
        </h2>
        {v?.kind === "missing" && <p className="text-[13px] text-ink-2">This {open.kind} is not in the copy. The copy holds what the Bridge sends.</p>}
        {v?.kind === "error" && <p className="text-[13px] text-wrong">Could not load it: {v.msg}. It is tried again in 5 s.</p>}
        {v?.kind === "ticket" && <TicketBody d={v.d} now={now} project={project} />}
        {v?.kind === "run" && (v.ticket ? <TicketBody d={v.ticket} now={now} project={project} run={v.d} /> : <RunBody d={v.d} now={now} />)}
        {v?.kind === "host" && <HostBody h={v.d} runs={v.runs} now={now} />}
        {v?.kind === "bridge" && <BridgeBody b={v.d} now={now} />}
        {v?.kind === "set" && <SetBody v={v} now={now} project={project} />}
        {v?.kind === "queue" && <QueueBody q={v.d} summary={v.summary} now={now} />}
        {v?.kind === "project" && <ProjectBody d={v.d} now={now} />}
      </div>
      {/* slot 5: the full page, always at the same place */}
      <div className="border-t border-rule px-4 py-2.5 text-[13px]">
        <Link href={full} className="text-accent hover:underline">
          Open {key} on its own page
        </Link>
        <span className="text-ink-3"> · Esc closes</span>
      </div>
    </aside>
  );
}

/** The full page of a group or release: the ticket list filtered by it (and by its Bridge when the key is on several). */
function setPage(kind: "group" | "release", id: string) {
  const { key, bridgeId } = parseSetId(id);
  return `/tickets?${kind}=${encodeURIComponent(key)}${bridgeId ? `&bridge=${bridgeId}` : ""}`;
}

const runKey = (jobKey: string) => {
  const m = /tickets:(\d+):(r\d+)$/.exec(jobKey);
  return m ? `${m[2]} of #${m[1]}` : jobKey;
};

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-4">
      <h3 className="mb-1.5 text-[12.5px] font-medium text-ink-3">{title}</h3>
      {children}
    </section>
  );
}

function TicketBody({ d, now, project, run }: { d: TicketDetailT; now: string; project?: string; run?: RunDetailT }) {
  const t = d.ticket;
  // the open run is always in the list, even when it is older than the latest 6
  const listed = d.runs.slice(0, 6);
  if (run && !listed.some((r) => r.job_key === run.run.job_key)) {
    const one = d.runs.find((r) => r.job_key === run.run.job_key);
    if (one) listed.push(one);
  }
  return (
    <>
      <Facts
        items={[
          { label: "Repository", value: t.project },
          { label: "Ref", value: t.external_ref ?? undefined },
          ...sourceFacts(t),
          { label: "Runs", value: `${t.runs} (${t.attempts} attempts)` },
          { label: "Cost", value: usdOf(t.cost_usd) },
          {
            label: "PR",
            value:
              t.pr_url || t.pr_state ? (
                <>
                  {t.pr_state}
                  {t.pr_state && t.pr_url ? " · " : ""}
                  {t.pr_url && (
                    <a className="text-accent hover:underline" href={t.pr_url} target="_blank" rel="noreferrer">
                      {prNo(t.pr_url)} ↗
                    </a>
                  )}
                </>
              ) : undefined,
          },
          { label: "Updated", value: <When iso={t.updated_at} now={now} /> },
          ...placeFacts(d, now),
        ]}
      />
      <Section title="Description">
        <DescriptionBody shared={d.text_shared} body={d.body} />
      </Section>
      <Section title="Agent summary">
        <SummaryBody shared={d.text_shared} summary={d.summary_md} />
      </Section>
      <Section title={`Runs · ${d.runs_total ?? d.runs.length}`}>
        <ul className="grid gap-1">
          {listed.map((r) => {
            const here = run?.run.job_key === r.job_key;
            return (
              <li key={r.job_key} className="grid gap-1.5">
                <div className="grid grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
                  <PeekLink kind={here ? "ticket" : "run"} id={here ? t.id : r.job_key} className="num inline-flex min-h-6 items-center text-accent hover:underline pointer-coarse:min-h-11" label={here ? `Hide the console of ${r.attempt ?? "run"}` : undefined} title={here ? "Hide the console" : undefined}>
                    {r.attempt ?? "run"}
                  </PeekLink>
                  <span className={`truncate ${here ? "font-medium text-ink" : "text-ink-2"}`}>
                    {word(r.state)} · {r.host ?? "no host"} · {dur(r.duration_s) ?? "—"}
                  </span>
                  <span className="text-ink-3">{r.started_at ? <When iso={r.started_at} now={now} /> : "—"}</span>
                </div>
                {here && <RunConsole d={run} />}
              </li>
            );
          })}
          {d.runs.length === 0 && <li className="text-[13px] text-ink-3">Not run yet.</li>}
        </ul>
        {(d.runs_total ?? d.runs.length) > 6 && <p className="mt-1 text-[12.5px] text-ink-3">The latest 6; all {d.runs_total ?? d.runs.length} on the full page.</p>}
      </Section>
      {/* slot 4: latest */}
      <Section title="Latest">
        <ul className="grid gap-2">
          {d.events.slice(0, 8).map((e) => (
            <li key={`${e.source}:${e.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 text-[13px]">
              <span className="min-w-0">
                <span className="font-medium">{eventWord(e)}</span>
                {eventText(e) && <span className="line-clamp-2 text-ink-2">{eventText(e)}</span>}
              </span>
              <span className="text-ink-3">
                <When iso={e.ts} now={now} />
              </span>
            </li>
          ))}
          {d.events.length === 0 && <li className="text-[13px] text-ink-3">No history in the copy.</li>}
        </ul>
      </Section>
      {project && project !== t.project && <p className="mt-3 text-[12.5px] text-ink-3">This ticket belongs to {t.project}, not the project you filter by.</p>}
    </>
  );
}

/** Queue, place, starts and why it waits: the ticket's entry in the Bridge's plan (a forecast), when there is one. */
function placeFacts(d: TicketDetailT, now: string) {
  if (d.queue === undefined && d.place === undefined) return [];
  const p = d.place;
  const queue = d.queue ? (
    <PeekLink kind="queue" id={d.queue.id} className="text-accent hover:underline">
      {d.queue.name}
    </PeekLink>
  ) : undefined;
  return [
    { label: "Queue", value: queue },
    { label: "Place", value: p ? (p.position ? `${p.position} in line${p.plan_old ? " (old plan)" : ""}` : "ready, not in line") : undefined },
    { label: "Starts", value: p?.position ? `${aboutWhen(p.starts_at, new Date(now))}${p.likely_host ? ` · likely on ${p.likely_host}` : ""} (forecast)` : undefined },
    { label: "Why it waits", value: p?.reason ?? undefined, title: p?.reason ?? undefined },
  ];
}

/** A queue in the side panel: progress, facts, what needs you, its tickets that are not done, the full page. */
export function QueueBody({ q, summary, now }: { q: TicketQueueT; summary: QueueSummaryT; now: string }) {
  const counts = countsOf(summary.by_state);
  const full = `/queues/${encodeURIComponent(q.page)}`;
  const first = summary.needs.find((t) => t.state === "blocked");
  return (
    <QueuePanelBody
      about={summary.about}
      counts={counts}
      fullHref={full}
      now={now}
      open={summary.open.map((t) => ({ id: t.id, title: t.title, state: t.state, project: t.project, updatedAt: t.updated_at }))}
      banner={
        needsOf(counts) > 0 ? (
          <div role="status" className="rounded-[10px] bg-person-bg px-3 py-2.5 text-[13px] ring-1 ring-line">
            <b className="font-semibold text-person">✕ {needsOf(counts)} need{needsOf(counts) === 1 ? "s" : ""} you.</b>{" "}
            {first ? <>#{first.id} stopped. </> : null}
            {counts.held > 0 && `${counts.held} wait for approval. `}
            <span className="mt-1.5 flex flex-wrap gap-2">
              {first && (
                <PeekLink kind="ticket" id={first.id} className="inline-flex min-h-7 items-center rounded-[7px] bg-surface px-2.5 font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
                  Open #{first.id}
                </PeekLink>
              )}
              {counts.held > 0 && (
                <Link href={`${full}?tab=held`} className="inline-flex min-h-7 items-center rounded-[7px] bg-surface px-2.5 font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
                  Review held tickets
                </Link>
              )}
            </span>
          </div>
        ) : null
      }
      facts={
        <Facts
          items={[
            { label: "Last change", value: summary.last_change ? <When iso={summary.last_change} now={now} /> : undefined },
            { label: "Priority", value: q.priority },
            { label: "Running / limit", value: `${q.running} / ${q.max_running ?? "no limit"}` },
            { label: "Tags", value: q.tags.length ? q.tags.join(" · ") : "no tags" },
          ]}
        />
      }
    />
  );
}

function SetBody({ v, now, project }: { v: Extract<Loaded, { kind: "set" }>; now: string; project?: string }) {
  if (v.sets.length > 1)
    return (
      <>
        <p className="text-[13px] text-ink-2">This {v.of} key is used on {v.sets.length} Bridges. Pick one; each counts its own tickets.</p>
        <ul className="mt-2 grid gap-1">
          {v.sets.map((s) => (
            <li key={s.bridge_id} className="text-[13px]">
              <PeekLink kind={v.of} id={setId(s.key, s.bridge_id)} className="inline-flex min-h-6 items-center text-accent hover:underline pointer-coarse:min-h-11">
                {s.bridge} · {doneText(s.done, s.tickets)}
              </PeekLink>
            </li>
          ))}
        </ul>
      </>
    );
  const s = v.sets[0];
  const states = Object.entries(s.by_state)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${n} ${word(k)}`)
    .join(" · ");
  return (
    <>
      <div className="mb-2" title={doneText(s.done, s.tickets)}>
        <Meter value={s.done} max={s.tickets} label={doneText(s.done, s.tickets)} />
      </div>
      <Facts
        items={[
          { label: "Progress", value: doneText(s.done, s.tickets) },
          { label: "Cancelled", value: s.cancelled ? `${s.cancelled}` : undefined },
          { label: "By state", value: states || undefined },
          { label: "Cost", value: usdOf(s.cost_usd), title: s.cost_usd === null ? undefined : `all ${s.tickets_with_cost} tickets with a cost, cancelled included` },
          { label: "Open PRs", value: `${s.open_prs}` },
          { label: "Projects", value: s.projects.join(", ") || undefined },
          { label: "Bridge", value: s.bridge },
          { label: "Updated", value: <When iso={s.updated_at} now={now} /> },
        ]}
      />
      <p className="mt-2 text-[12.5px] text-ink-3">
        {project ? `Counting only project “${project}”. ` : ""}
        {COUNT_NOTE}
      </p>
      {/* slot 4: latest */}
      <Section title={`Tickets · ${v.total}`}>
        <ul className="grid gap-1">
          {v.tickets.slice(0, 8).map((t) => (
            <li key={t.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
              <PeekLink kind="ticket" id={t.id} className="inline-flex min-h-6 min-w-0 items-center truncate text-accent hover:underline pointer-coarse:min-h-11" title={t.title}>
                <span className="truncate">#{t.id} {t.title}</span>
              </PeekLink>
              <span className="text-ink-3">{word(t.state)}</span>
            </li>
          ))}
          {v.tickets.length === 0 && <li className="text-[13px] text-ink-3">No tickets in the copy.</li>}
        </ul>
        {v.total > 8 && <p className="mt-1 text-[12.5px] text-ink-3">{v.total - 8} more on the full page.</p>}
      </Section>
    </>
  );
}

function eventWord(e: TicketDetailT["events"][number]) {
  const d = e.data as Record<string, unknown>;
  if (e.kind === "state") return `${word(String(d.from ?? "?"))} → ${word(String(d.to ?? "?"))}`;
  if (e.kind === "job.finished") return `Run finished: ${String(d.outcome ?? "?").replace("_", " ")}`;
  if (e.kind === "landing.checked") return `Landing check: ${String(d.result ?? "done")}`;
  const words: Record<string, string> = {
    comment: "Comment",
    flag: "Flag",
    link: "Link",
    claim: "Claimed",
    release: "Released",
    "landing.conflict": "Landing check: conflict",
    "reconcile.pr_merged": "PR merged",
    "reconcile.report_missing": "Report missing",
    "item.claimed": "Claimed",
    "item.released": "Released",
    "item.in_review": "In review",
    "item.blocked": "Blocked",
    "job.submitted": "Run submitted",
  };
  return words[e.kind] ?? e.kind.replace(/[._]/g, " ");
}

function eventText(e: TicketDetailT["events"][number]) {
  const d = e.data as Record<string, unknown>;
  if (e.kind === "reconcile.pr_merged" && d.pr_url) return `PR ${prNo(String(d.pr_url))}`;
  if (e.kind === "landing.checked" || e.kind === "landing.conflict") return d.branch ? String(d.branch) : "";
  if (e.kind === "link") return [d.pr_url && `PR ${prNo(String(d.pr_url))}`, d.branch && String(d.branch), typeof d.cost_usd === "number" && usdOf(d.cost_usd)].filter(Boolean).join(" · ");
  return (e.body ?? "").split("\n").find((l) => l.trim()) ?? "";
}

function RunBody({ d, now }: { d: RunDetailT; now: string }) {
  const r = d.run;
  const st = r.active ? stageOf(r.phase) : null;
  return (
    <>
      {st && (
        <div className="mb-3">
          <StageTrack stage={st.stage} />
        </div>
      )}
      <Facts
        items={[
          { label: "Ticket", value: r.ticket_id !== null ? <PeekLink kind="ticket" id={r.ticket_id} className="text-accent hover:underline">#{r.ticket_id} · {word(r.ticket_state ?? "")}</PeekLink> : undefined },
          { label: "Host", value: r.host ? <PeekLink kind="host" id={r.host} className="text-accent hover:underline">{r.host}</PeekLink> : undefined },
          { label: "Runner · route", value: [r.runner, r.route].filter(Boolean).join(" · ") || undefined },
          { label: "Phase", value: r.phase ?? undefined },
          { label: "Started", value: r.started_at ? <When iso={r.started_at} now={now} /> : undefined },
          { label: r.active ? "Running for" : "Took", value: dur(r.active && r.started_at ? Math.round((Date.parse(now) - Date.parse(r.started_at)) / 1000) : r.duration_s) },
          { label: "Prefect", value: r.run_url ? <a className="text-accent hover:underline" href={r.run_url} target="_blank" rel="noreferrer">flow run ↗</a> : undefined },
        ]}
      />
      <Section title="Latest log lines">
        <RunConsole d={d} />
      </Section>
    </>
  );
}

/** The run's console: the tail of its log, the same in the ticket's panel and alone. */
function RunConsole({ d }: { d: RunDetailT }) {
  const r = d.run;
  return (
    <ConsoleView
      key={r.job_key}
      mode="tail"
      source={{ jobKey: r.job_key, ticket: r.ticket_id }}
      run={consoleRun({ label: `${r.attempt ? `r${r.attempt}` : "run"}${r.ticket_id !== null ? ` of #${r.ticket_id}` : ""}`, state: r.state, durationS: r.duration_s })}
      // the whole log is on the ticket's page, with this run chosen
      openHref={r.ticket_id !== null ? `/tickets/${r.ticket_id}?console=${encodeURIComponent(r.job_key)}` : undefined}
      height="22rem"
      fallback={d.log.lines.map((l) => ({ n: l.n, text: l.message }))}
      fallbackNote={d.log.lines.length ? `${d.log.lines.length} lines copied earlier${d.log.final ? ", after the run had ended" : ""}.` : "No log lines in the copy yet."}
    />
  );
}

function HostBody({ h, runs, now }: { h: HostT; runs: RunDetailT["run"][]; now: string }) {
  return (
    <>
      <HostDetails h={h} />
      <Section title={`Latest runs on ${h.name}`}>
        <ul className="grid gap-1">
          {runs.map((r) => (
            <li key={r.job_key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-[13px]">
              <PeekLink kind="run" id={r.job_key} className="min-w-0 truncate text-accent hover:underline" title={r.title ?? undefined}>
                #{r.ticket_id} {r.title}
              </PeekLink>
              <span className="text-ink-3">
                {word(r.state)} · {r.started_at ? <When iso={r.started_at} now={now} /> : "—"}
              </span>
            </li>
          ))}
          {runs.length === 0 && <li className="text-[13px] text-ink-3">No runs on this host in the copy.</li>}
        </ul>
      </Section>
    </>
  );
}

function BridgeBody({ b, now }: { b: BridgeT; now: string }) {
  return (
    <>
      <Facts
        items={[
          { label: "Last seen", value: b.last_seen_at ? <When iso={b.last_seen_at} now={now} /> : "never" },
          { label: "Token", value: b.token_prefix ? <span className="font-mono">{b.token_prefix}…</span> : "no live token" },
          { label: "Token made", value: b.token_created_at ? <When iso={b.token_created_at} now={now} /> : undefined },
          { label: "Last used", value: b.last_used_at ? <When iso={b.last_used_at} now={now} /> : undefined },
          { label: "Created", value: <When iso={b.created_at} now={now} /> },
        ]}
      />
      {/* slot 4: latest */}
      <Section title="Latest">
        <p className="text-[13px] text-ink-2">
          {b.status === "connected"
            ? "Sending data now."
            : b.status === "offline"
              ? "Was connected; no call since it was last seen."
              : b.token_prefix
                ? b.token_unused
                  ? "Token made, not used yet. Run torca web connect on the Bridge machine; an unused token ends after 7 days."
                  : "Token used, but the Bridge has not said hello yet."
                : "No live token. An admin creates one."}
          {b.live_tokens > 1 && " A replaced token is still live until the new one is first used, or for 24 hours."}
        </p>
      </Section>
    </>
  );
}
