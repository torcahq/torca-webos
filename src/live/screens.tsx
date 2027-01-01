/**
 * Live screens: what torca handles now, read from the copy the Bridge pushes (torca web run → /connect/v1).
 * Server components; each page wraps them in <Suspense>.
 */
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";

import { Card, Empty, List, ListHead, ListRow, Meter, Mono, When } from "@/ui/kit";
import { TicketHead, TicketRow as TicketRowView, type TicketSlot } from "@/ui/rows";
import { Shell, type BridgeBar } from "@/ui/shell";

import { getBridgeChoices, getFilterValues, getHosts, getProjects, getRunPage, getSets, getSync, getTicketCounts, getTicketPage, type SetKind, type SetRow, type TicketFilter, type TicketRow } from "./data";
import { getRunCount } from "./data-api";
import { capped, cleanSearch, PAGE_MAX } from "@/db/paging";
import { NEEDS_YOU } from "@/db/needs";
import { MovedNotice, NoMatch, PageGone, tryPage } from "./paged";
import { Pager, SearchBox, SetPicker } from "./pager";
import { HostRows } from "./host-rows";

import { ageS, COUNT_NOTE, doneText, hostWord, iso, setId, usdOf, word } from "./format";
import { redirect } from "next/navigation";

import { access } from "@/auth/access";
import { chosenBridge } from "@/auth/bridge";
import { chooseBridge } from "@/app/bridge-choice";

import { LiveAccount } from "./account";
import { Welcome } from "./welcome";
import { PeekLink, PeekPanel } from "./peek";
import { RunRows } from "./run-rows";
import { listRow } from "./row-map";

export { RunRows, type RunRowLike } from "./run-rows";
import { BridgeSwitcher } from "./bridge-switcher";
import { QueueSwitcher } from "./queue-switcher";
import { getQueues } from "./data-queues";
import { LINKS } from "./links";
import { heldData, HeldList } from "./held-live";
import { EventsTab } from "./work-more";
import { isGroup } from "./data-work";
import { LiveLoadingFrame, ShellMemo } from "./live-loading";
import { AutoRefresh } from "./refresh";
import { isOpen } from "./queues-map";

export { LINKS } from "./links";

/** Adds the chosen project to a link, so the choice stays while you move between pages. */
export function withProject(href: string, project?: string) {
  if (!project) return href;
  return `${href}${href.includes("?") ? "&" : "?"}project=${encodeURIComponent(project)}`;
}

/** Adds the chosen queue (the top bar's queue filter) to a link. */
export function withQueue(href: string, queue?: string) {
  if (!queue) return href;
  return `${href}${href.includes("?") ? "&" : "?"}queue=${encodeURIComponent(queue)}`;
}

/* ---------- frame ---------- */

export async function LiveShell({
  page,
  title,
  sub,
  actions,
  project,
  queue,
  picker = true,
  keep,
  peek = true,
  children,
}: {
  page: keyof typeof LINKS;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  /** chosen project; undefined = all */
  project?: string;
  /** chosen queue (the top bar's queue filter); undefined = all */
  queue?: string;
  /** the queue filter narrows this page (off on pages that are not per queue: it then says why) */
  picker?: boolean;
  /** this page's own query values (range, view, host…) that the queue filter keeps; `queue` and `project` are added by the shell */
  keep?: Record<string, string | undefined>;
  /** mount the side panel, which opens the record named by `?open=`; off on a page that uses `?open=` for its own choice */
  peek?: boolean;
  children: (now: Date) => ReactNode;
}) {
  await connection();
  // the real gate: the proxy can be skipped by a path that looks like a file, this cannot
  const who = await access();
  if (!who.ok) redirect("/sign-in");
  const now = new Date();
  const [sync, counts, hostRows, projects, queueRows, bridges, chosen] = await Promise.all([getSync(), getTicketCounts(project), getHosts(), getProjects(), getQueues(), getBridgeChoices(now), chosenBridge()]);
  const links = Object.fromEntries(Object.entries(LINKS).map(([k, v]) => [k, withQueue(withProject(v, project), queue)]));
  const kept = new URLSearchParams(Object.entries(keep ?? {}).filter((e): e is [string, string] => Boolean(e[1]) && e[0] !== "queue")).toString();
  const bare = kept ? `${LINKS[page]}?${kept}` : LINKS[page];
  const here = withProject(bare, project);
  const NOT_PER_QUEUE: Partial<Record<keyof typeof LINKS, string>> = {
    Machines: "machines serve every queue",
    Tickets: "one ticket",
    Settings: "settings cover everything",
  };
  // a name can stand for one queue on each Bridge: one choice, its counts added
  const choices = new Map<string, { name: string; running: number; ready: number; held: number; paused: boolean }>();
  for (const q of queueRows.filter(isOpen)) {
    const c = choices.get(q.name) ?? { name: q.name, running: 0, ready: 0, held: 0, paused: true };
    choices.set(q.name, { ...c, running: c.running + q.running, ready: c.ready + q.ready, held: c.held + q.held, paused: c.paused && q.paused });
  }
  const queueChoices = [...choices.values()];
  const hrefFor = Object.fromEntries([["__all", here], ...queueChoices.map((c) => [c.name, withQueue(here, c.name)])]) as Record<string, string> & { __all: string };
  const age = sync && sync.syncedAt.getTime() > 0 ? ageS(sync.syncedAt, now) : null;
  let bridge: BridgeBar;
  if (!sync || age === null) bridge = { state: "waiting", name: sync?.bridge ?? "home", sync: "waiting for the first copy" };
  else if (sync.lastError || age > sync.push.staleS)
    bridge = { state: "offline", name: sync.bridge, sync: `last copy ${age} s ago${sync.lastError ? " · torca CLI failed" : ""}` };
  else bridge = { state: "live", name: sync.bridge, sync: `copied ${age} s ago · ${sync.push.every}` };
  if (bridges.length === 0) bridge = { state: "none" };
  else if (!chosen && bridges.length > 1) bridge = { ...bridge, name: undefined, many: bridges.length, state: bridges.some((b) => b.state === "offline") ? "offline" : bridge.state };
  // the total each page lists, never only the ones with a problem (docs/ui-rules.md)
  const navCounts = {
    Queues: { n: queueRows.filter(isOpen).length },
    Tickets: { n: allCount(counts) },
    Machines: { n: hostRows.length },
  };
  return (
    <Shell
      page={page}
      title={title}
      sub={sub}
      actions={actions}
      bridge={bridge}
      bridgeMenu={<BridgeSwitcher current={chosen ?? undefined} items={bridges} after={bare} choose={chooseBridge} panel={peek} />}
      account={<LiveAccount name={who.me.userName} />}
      crumb={
        <span className="flex min-w-0 items-center gap-1.5">
          <QueueSwitcher current={queue} hrefFor={hrefFor} disabled={picker ? undefined : (NOT_PER_QUEUE[page] ?? "this page covers every queue")} items={queueChoices} />
          {/* `?project=` narrows every page that reads it: say so on each of them, with a way out */}
          {project && page !== "Settings" && (
            <Link href={withQueue(bare, queue)} title={`Repository: ${project}`} aria-label={`Remove filter Repository: ${project}`} className="inline-flex min-h-6 min-w-0 items-center gap-1.5 rounded-full bg-accent-bg px-2.5 text-[12.5px] font-medium text-accent hover:underline pointer-coarse:min-h-11">
              <span className="max-w-40 truncate">
                <span className="hidden @[640px]/top:inline">Repository: </span>
                {project}
              </span>
              <span aria-hidden>×</span>
            </Link>
          )}
        </span>
      }
      links={links}
      navCounts={navCounts}
    >
      <AutoRefresh />
      <ShellMemo me={who.me.userName} bridge={bridge} navCounts={navCounts} />
      {peek && (
        <Suspense fallback={null}>
          <PeekPanel project={project} />
        </Suspense>
      )}
      {project && !projects.some((p) => p.project === project) && (
        <p className="mb-4 text-[13px] text-ink-2">No ticket in the copy belongs to project “{project}”.</p>
      )}
      {bridge.state === "offline" && sync && (
        <section role="alert" className="mb-4 rounded-[12px] bg-wrong-bg px-4 py-3 ring-1 ring-line">
          <p className="font-semibold text-wrong">
            ✕ The copy is {age} s old: what you see is the state at <When iso={iso(sync.syncedAt)} now={now.toISOString()} />.
          </p>
          <p className="text-[13px] text-ink-2">
            {sync.lastError ? (
              <>
                The last push from the Bridge failed: <Mono>{sync.lastError.split("\n")[0].slice(0, 200)}</Mono>
              </>
            ) : (
              "The connector on the Bridge machine has stopped sending. Check `torca web run` there."
            )}
          </p>
        </section>
      )}
      {/* without a Bridge every list would be empty: say what to do first instead */}
      {bridges.length === 0 && page !== "Settings" ? <Welcome admin={who.me.role === "admin"} /> : children(now)}
    </Shell>
  );
}

export function TabLinks({ items, current, label = "Filter" }: { items: { label: string; n?: number; href: string }[]; current: string; label?: string }) {
  return (
    <nav className="flex flex-wrap gap-1 rounded-[9px] bg-surface p-1 shadow-[inset_0_0_0_1px_var(--color-line)]" aria-label={label}>
      {items.map((t) => (
        <Link
          key={t.label}
          href={t.href}
          aria-current={t.label === current ? "page" : undefined}
          className={`inline-flex min-h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[13px] pointer-coarse:min-h-11 ${
            t.label === current ? "bg-accent-bg font-semibold text-accent" : "text-ink-2 hover:text-ink"
          }`}
        >
          {t.label}
          {t.n !== undefined && <span className="num text-ink-3">{t.n}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function LinkButton({ href, children, external }: { href: string; children: ReactNode; external?: boolean }) {
  const cls = "inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-[7px] bg-surface px-2.5 text-[13px] font-medium whitespace-nowrap text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11";
  return external ? (
    <a href={href} target="_blank" rel="noreferrer" className={cls}>
      {children}
    </a>
  ) : (
    <Link href={href} className={cls}>
      {children}
    </Link>
  );
}

/* ---------- records ---------- */


/**
 * The Tickets list: the shared `TicketRow`, one per ticket. This list reads no queue, machine, run time or reason, so it
 * hides those slots (the same for every row); what it does read is state, repository and cost. Group, release, source,
 * runs and PR are in the side panel. The one action is the link to the ticket's runs.
 */
const TICKET_HIDE: TicketSlot[] = ["queue", "machine", "runTime", "reason"];

export function TicketRows({ rows, project }: { rows: Omit<TicketRow, "sortAt">[]; now?: Date; project?: string }) {
  return (
    <div className="@container">
      <TicketHead hide={TICKET_HIDE} actions="5rem" />
      <div className="divide-y divide-rule">
        {rows.map((t) => (
          <TicketRowView key={`${t.bridgeId}:${t.id}`} t={listRow(t, word, usdOf)} hide={TICKET_HIDE} actions={<LinkButton href={ticketsHref({ tab: "runs", ticket: String(t.id) }, project)}>Runs</LinkButton>} actionsWidth="5rem" />
        ))}
      </div>
    </div>
  );
}

export { hostWord };

export { HostRows };

/* ---------- screens ---------- */

/** The cookie that remembers the chosen page size of "Needs you" in this browser (set by PageNav). */
export const NEEDS_SIZE_COOKIE = "torca_needs_size";

/** Live's "Needs you" paging as the URL holds it: ?needs_page=&needs_size= (the size falls back to the cookie). */
export type NeedsQuery = { page?: string; size?: string };

const tabLabel = (s: string) => (s === "all" ? "All" : s === "needs" ? "Needs you" : word(s));
/** What "All" lists: every ticket but the cancelled ones, unless a search asks for them too. */
const allCount = (counts: Record<string, number>, withCancelled = false) =>
  Object.entries(counts).reduce((sum, [state, n]) => sum + (state === "cancelled" && !withCancelled ? 0 : n), 0);

const TICKET_TABS = ["all", "needs", "ready", "running", "in_review", "blocked", "held", "done", "cancelled"];
export const TICKET_TABS_OF = ["tickets", "runs", "events", "groups", "releases"] as const;
export type TicketTab = (typeof TICKET_TABS_OF)[number];

/** The ticket filters and the search as the page's own URL values: ?source=&source_type=&group=&release=&bridge=&q= */
export type TicketsQuery = { state?: string; tab?: string; /** the old name of `tab` */ view?: string; ticket?: string; host?: string; queue?: string; page?: string; size?: string; source?: string; source_type?: string; group?: string; release?: string; bridge?: string; q?: string; cursor?: string };
const FILTERS = [
  { name: "source", label: "Source system", of: "source" },
  { name: "source_type", label: "Source type", of: "sourceType" },
] as const;
const SET_FILTERS = [
  { name: "group", label: "Group", kind: "group" },
  { name: "release", label: "Release", kind: "release" },
] as const;
const FILTER_KEYS = ["source", "source_type", "group", "release", "bridge"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * /tickets with the page's own values (state, view, filters, search) and the project: what tabs, chips and the project
 * switcher keep. Never the cursor: a link that changes what the list holds starts at page 1.
 */
function ticketsHref(q: TicketsQuery, project?: string) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v && k !== "cursor" && k !== "page" && k !== "view") p.set(k, v);
  return withProject(p.size ? `/tickets?${p}` : "/tickets", project);
}

/**
 * The filters that have values, in a plain GET form (the URL is the state; the cursor is not in it, so applying goes
 * back to page 1): selects for source system and type, which are few; a search-as-you-type box for groups and
 * releases, which can be thousands. A chip with × removes each active one.
 */
function TicketFilters({ q, values, project }: { q: TicketsQuery; values: Awaited<ReturnType<typeof getFilterValues>>; project?: string }) {
  const shown = FILTERS.filter((f) => values[f.of].length > 0 || q[f.name]);
  const sets = SET_FILTERS.filter((f) => values[f.kind] || q[f.name]);
  const labels = { source: "Source system", source_type: "Source type", group: "Group", release: "Release" } as const;
  const active = (["source", "source_type", "group", "release"] as const).filter((k) => q[k]);
  const box = "min-h-8 max-w-56 rounded-[7px] bg-surface px-2 text-[13px] shadow-[inset_0_0_0_1px_var(--color-line)] pointer-coarse:min-h-11";
  const chip = "inline-flex min-h-6 items-center gap-1.5 rounded-full bg-accent-bg px-2.5 text-[12.5px] font-medium text-accent hover:underline pointer-coarse:min-h-11";
  if (!shown.length && !sets.length && !q.bridge) return null;
  return (
    <div className="flex flex-col gap-2">
      <form method="get" action="/tickets" className="flex flex-wrap items-end gap-x-3 gap-y-2">
        {project && <input type="hidden" name="project" value={project} />}
        {q.state && <input type="hidden" name="state" value={q.state} />}
        {q.bridge && <input type="hidden" name="bridge" value={q.bridge} />}
        {q.queue && <input type="hidden" name="queue" value={q.queue} />}
        {q.q && <input type="hidden" name="q" value={q.q} />}
        {shown.map((f) => (
          <label key={f.name} className="grid gap-0.5 text-[12px] text-ink-3">
            {f.label}
            <select name={f.name} defaultValue={q[f.name] ?? ""} className={box}>
              <option value="">Any</option>
              {[...new Set([...(q[f.name] ? [q[f.name]!] : []), ...values[f.of]])].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ))}
        {sets.map((f) => (
          <SetPicker key={f.name} kind={f.kind} name={f.name} label={f.label} value={q[f.name]} project={project} />
        ))}
        <button type="submit" className="inline-flex min-h-8 items-center rounded-[7px] bg-surface px-3 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11">
          Apply filters
        </button>
        {values.sourceMore && <span className="self-center text-[12px] text-ink-3">Showing the first 200 source values.</span>}
      </form>
      {(active.length > 0 || q.bridge) && (
        <div className="flex flex-wrap items-center gap-2" aria-label="Active filters" role="group">
          {active.map((k) => (
            <Link key={k} href={ticketsHref({ ...q, [k]: undefined }, project)} className={chip} aria-label={`Remove filter ${labels[k]}: ${q[k]}`}>
              <span className="max-w-64 truncate" title={q[k]}>
                {labels[k]}: {q[k]}
              </span>{" "}
              <span aria-hidden>×</span>
            </Link>
          ))}
          {q.bridge && (
            <Link href={ticketsHref({ ...q, bridge: undefined }, project)} className={chip} aria-label="Remove filter Bridge">
              One Bridge <span aria-hidden>×</span>
            </Link>
          )}
          {active.length + (q.bridge ? 1 : 0) > 1 && (
            <Link href={ticketsHref({ state: q.state, view: q.view, q: q.q, queue: q.queue }, project)} className="inline-flex min-h-6 items-center text-[12.5px] text-ink-2 hover:underline pointer-coarse:min-h-11">
              Clear all filters
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

/** "7 of 9 done" with a thin meter: the word is the signal, the bar only adds to it. */
function Progress({ s, wide }: { s: SetRow; wide?: boolean }) {
  return (
    <span className="block">
      <span className="num">{doneText(s.done, s.tickets)}</span>
      <span className={`mt-1 block ${wide ? "max-w-64" : ""}`}>
        <Meter value={s.done} max={s.tickets} label={doneText(s.done, s.tickets)} />
      </span>
    </span>
  );
}

const noteLine = (project?: string) => (
  <p className="text-[13px] text-ink-2">
    {project && <>Counting only project “{project}”. </>}
    {COUNT_NOTE}
  </p>
);

/** The group's (and the release's) progress above the filtered ticket list. */
async function SetProgress({ kind, keyName, project, bridge }: { kind: SetKind; keyName: string; project?: string; bridge?: string }) {
  const { rows } = await getSets({ kind, key: keyName, project, bridge });
  if (!rows.length) return null;
  const word_ = kind === "group" ? "Group" : "Release";
  return (
    <section className="grid gap-2 rounded-[12px] bg-surface px-4 py-3 shadow-card ring-1 ring-line" aria-label={`${word_} ${keyName}`}>
      {rows.map((s) => (
        <div key={s.bridgeId} className="grid items-center gap-x-4 gap-y-1 text-[13px] @[700px]:grid-cols-[minmax(0,1fr)_14rem_auto]">
          <p className="min-w-0 truncate">
            <span className="font-semibold">{word_} {s.key}</span>
            {rows.length > 1 && <span className="text-ink-3"> · Bridge {s.bridgeName}</span>}
          </p>
          <Progress s={s} wide />
          <p className="text-ink-2">
            {[s.cancelled ? `${s.cancelled} cancelled` : null, usdOf(s.costUsd) ? `${usdOf(s.costUsd)} so far` : null, `${s.openPrs} open PR${s.openPrs === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}
          </p>
        </div>
      ))}
      {noteLine(project)}
    </section>
  );
}

const setCols = "13rem 5rem 5rem 7rem";

/** One row per group or release: key · "7 of 9 done" · cost · open PRs · updated. No status: a set has none. */
function SetRows({ rows, now, project, kind }: { rows: SetRow[]; now: Date; project?: string; kind: SetKind }) {
  const seen = new Map<string, number>();
  for (const r of rows) seen.set(r.key, (seen.get(r.key) ?? 0) + 1);
  return (
    <>
      <ListHead labels={["Progress", "Cost", "Open PRs", "Updated"]} columns={setCols} status={false} wide="lg" actionsWidth="6rem" />
      <List>
        {rows.map((r) => {
          const shared = (seen.get(r.key) ?? 0) > 1;
          const q = { [kind]: r.key, ...(shared ? { bridge: r.bridgeId } : {}) };
          return (
            <ListRow
              key={`${r.bridgeId}:${r.key}`}
              name={
                <PeekLink kind={kind} id={setId(r.key, shared ? r.bridgeId : undefined)} className="block truncate hover:text-accent hover:underline aria-[current=true]:text-accent" title={r.key}>
                  {r.key}
                </PeekLink>
              }
              context={[r.cancelled ? `${r.cancelled} cancelled` : null, r.projects.join(", "), shared ? `Bridge ${r.bridgeName}` : null].filter(Boolean).join(" · ")}
              columns={setCols}
              wide="lg"
              actionsWidth="6rem"
              cells={[
                { label: "Progress", value: <Progress s={r} />, title: doneText(r.done, r.tickets) },
                { label: "Cost", value: usdOf(r.costUsd), title: r.costUsd === null ? undefined : `all ${r.ticketsWithCost} tickets with a cost, cancelled included` },
                { label: "Open PRs", value: `${r.openPrs}` },
                { label: "Updated", value: <When iso={iso(r.updatedAt)} now={now.toISOString()} /> },
              ]}
              actions={<LinkButton href={ticketsHref(q, project)}>Tickets</LinkButton>}
            />
          );
        })}
      </List>
    </>
  );
}

export async function LiveTickets({ query, project }: { query: TicketsQuery; project?: string }) {
  const asked = query.tab ?? query.view ?? "";
  const view: TicketTab = (TICKET_TABS_OF as readonly string[]).includes(asked) ? (asked as TicketTab) : "tickets";
  const current = query.state && TICKET_TABS.includes(query.state) ? query.state : "all";
  const clean = (v?: string) => (v && v.length <= 300 ? v : undefined);
  const search = cleanSearch(query.q);
  const q: TicketsQuery = {
    source: clean(query.source), source_type: clean(query.source_type), group: clean(query.group), release: clean(query.release),
    bridge: query.bridge && UUID.test(query.bridge) ? query.bridge.toLowerCase() : undefined, q: search, queue: clean(query.queue),
  };
  const f: TicketFilter = { source: q.source, sourceType: q.source_type, group: q.group, release: q.release, bridge: q.bridge };
  const filtered = Object.values(f).some(Boolean) || Boolean(q.queue);
  // "needs" is not a state: it is blocked and held together (what Live's "Show more" opens)
  const needs = current === "needs";
  const own = { state: current === "all" ? undefined : current, tab: view === "tickets" ? undefined : view };
  const views = [
    { label: "Tickets", href: ticketsHref({ ...q }, project), view: "tickets" },
    { label: "Runs", href: ticketsHref({ tab: "runs" }, project), view: "runs" },
    { label: "Events", href: ticketsHref({ tab: "events" }, project), view: "events" },
    { label: "Groups", href: ticketsHref({ tab: "groups" }, project), view: "groups" },
    { label: "Releases", href: ticketsHref({ tab: "releases" }, project), view: "releases" },
  ];
  const tid = view === "runs" && query.ticket && /^\d{1,9}$/.test(query.ticket) ? query.ticket : undefined;
  const host = view === "runs" && query.host ? query.host : undefined;
  const eventGroup = view === "events" && isGroup(query.group) ? query.group : undefined;
  return (
    <LiveShell
      page="Tickets"
      project={project}
      queue={q.queue}
      picker={view === "tickets"}
      title="Tickets"
      sub="Tickets, their runs and events, groups and releases"
      keep={view === "tickets" ? { ...own, ...q } : view === "runs" ? { tab: "runs", ticket: tid, host } : view === "events" ? { tab: "events", group: eventGroup } : { tab: own.tab, q: search }}
    >
      {async (now) => {
        const switcher = <TabLinks label="Tab" current={views.find((v) => v.view === view)!.label} items={views} />;
        if (view === "runs" || view === "events")
          return (
            <div className="@container grid grid-cols-1 gap-4">
              <div className="flex flex-wrap items-center gap-3">{switcher}</div>
              {view === "runs" ? <RunsTab ticket={tid} host={host} cursor={query.cursor} project={project} now={now} /> : <EventsTab group={eventGroup} cursor={query.cursor} project={project} now={now} />}
            </div>
          );
        if (view !== "tickets") {
          const kind: SetKind = view === "groups" ? "group" : "release";
          const noun = kind === "group" ? "groups" : "releases";
          const page = await tryPage(getSets({ kind, project, q: search, cursor: query.cursor, limit: PAGE_MAX }));
          return (
            <div className="@container grid grid-cols-1 gap-4">
              <div className="flex flex-wrap items-center gap-3">
                {switcher}
                <SearchBox label={`Search ${noun}`} placeholder={`Search ${noun} by key`} />
              </div>
              {noteLine(project)}
              <Card
                title={kind === "group" ? "Groups" : "Releases"}
                count={page === "bad" ? undefined : page.total.exact ? page.total.n.toLocaleString("en-US") : `${page.total.n.toLocaleString("en-US")}+`}
                meta={search ? `matching “${search}” · newest change first` : "newest change first"}
                flush
                foot={page !== "bad" && page.rows.length > 0 && <Pager start={page.start} count={page.rows.length} total={page.total} next={page.next} prev={page.prev} noun={noun} />}
              >
                {page === "bad" ? (
                  <PageGone bad noun={noun} />
                ) : page.rows.length ? (
                  <SetRows rows={page.rows} now={now} project={project} kind={kind} />
                ) : page.emptyLater ? (
                  <PageGone noun={noun} />
                ) : search ? (
                  <NoMatch noun={noun} search />
                ) : (
                  <div className="px-4 py-4">
                    <Empty title={`No ${noun} yet.`}>{kind === "group" ? "Groups" : "Releases"} appear when a ticket names one.</Empty>
                  </div>
                )}
              </Card>
            </div>
          );
        }
        // a queue's name can stand for one queue on each Bridge
        const fq: TicketFilter = q.queue ? { ...f, queues: (await getQueues()).filter((x) => !x.deletedAt && x.name === q.queue).map((x) => ({ bridgeId: x.bridgeId, id: x.id })) } : f;
        const [page, counts, values] = await Promise.all([
          tryPage(getTicketPage({ state: needs ? undefined : own.state, states: needs ? NEEDS_YOU : undefined, notState: current === "all" && !search ? "cancelled" : undefined, project, filter: fq, q: search, cursor: query.cursor, limit: PAGE_MAX })),
          getTicketCounts(project, fq, search),
          getFilterValues(project),
        ]);
        // cancelled tickets have their own tab; a search on All finds them too
        const total = allCount(counts, Boolean(search));
        const matchingNeeds = NEEDS_YOU.reduce((n, st) => n + (counts[st] ?? 0), 0);
        const matching = current === "all" ? total : needs ? matchingNeeds : (counts[current] ?? 0);
        if (own.state === "held") {
          // the held filter carries the bulk Approve (and its Undo): the list of src/live/held-live.tsx, filtered by the URL
          const d = await heldData({ project, queue: clean(query.queue), group: q.group, release: q.release, q: search, page: query.page, size: query.size }, now);
          return (
            <div className="@container grid grid-cols-1 gap-4">
              <div className="flex flex-wrap items-center gap-3">{switcher}</div>
              <TabLinks
                current={tabLabel(current)}
                items={TICKET_TABS.map((s) => ({ label: tabLabel(s), n: s === "all" ? total : s === "needs" ? matchingNeeds : (counts[s] ?? 0), href: ticketsHref({ state: s === "all" ? undefined : s, ...(s === "held" ? { queue: q.queue } : { ...q }) }, project) }))}
              />
              <HeldList d={d} />
            </div>
          );
        }
        return (
          <div className="@container grid grid-cols-1 gap-4">
            <div className="flex flex-wrap items-center gap-3">
              {switcher}
              <SearchBox label="Search tickets" placeholder="Search: #126, ABC-12, external ref or title words" />
            </div>
            <TicketFilters q={{ ...q, state: own.state }} values={values} project={project} />
            {q.group && <SetProgress kind="group" keyName={q.group} project={project} bridge={q.bridge} />}
            {q.release && <SetProgress kind="release" keyName={q.release} project={project} bridge={q.bridge} />}
            <TabLinks
              current={tabLabel(current)}
              items={TICKET_TABS.map((s) => ({ label: tabLabel(s), n: s === "all" ? total : s === "needs" ? matchingNeeds : (counts[s] ?? 0), href: ticketsHref({ ...q, state: s === "all" ? undefined : s }, project) }))}
            />
            <Card
              title={current === "all" ? "All tickets" : tabLabel(current)}
              count={matching.toLocaleString("en-US")}
              meta={search ? `matching “${search}” · newest change first` : current === "all" ? "newest change first · cancelled ones have their own tab" : "newest change first"}
              flush
              foot={page !== "bad" && page.rows.length > 0 && <Pager start={page.start} count={page.rows.length} total={capped(matching)} next={page.next} prev={page.prev} noun="tickets" />}
            >
              {page !== "bad" && page.rows.length > 0 && <MovedNotice n={page.changedSince} noun="tickets" />}
              {page === "bad" ? (
                <PageGone bad noun="tickets" />
              ) : page.rows.length ? (
                <TicketRows rows={page.rows} now={now} project={project} />
              ) : page.emptyLater ? (
                <PageGone noun="tickets" />
              ) : search || filtered ? (
                <NoMatch noun="tickets" search={!!search} filters={filtered} filterKeys={FILTER_KEYS} />
              ) : (
                <div className="px-4 py-4">
                  <Empty title={`No ${needs ? "tickets that need you" : `${word(current)} tickets`}.`}>Tickets show here as soon as the Bridge sends them.</Empty>
                </div>
              )}
            </Card>
          </div>
        );
      }}
    </LiveShell>
  );
}

/** The Runs tab of Tickets: every run, or those of one ticket or one machine, newest first. A click opens the run in its ticket's panel. */
async function RunsTab({ ticket, host, cursor, project, now }: { ticket?: string; host?: string; cursor?: string; project?: string; now: Date }) {
  const tid = ticket && /^\d{1,9}$/.test(ticket) ? Number(ticket) : undefined;
  const o = { ticket: tid, host, project: tid !== undefined || host ? undefined : project };
  const [page, total] = await Promise.all([tryPage(getRunPage({ ...o, cursor, limit: PAGE_MAX })), getRunCount(o)]);
  return (
    <>
      {(tid !== undefined || host) && (
        <div className="flex flex-wrap items-center gap-3">
          <LinkButton href={ticketsHref({ tab: "runs" }, project)}>All runs</LinkButton>
        </div>
      )}
      <Card
        title={tid !== undefined ? `Runs of ticket #${tid}` : host ? `Runs on ${host}` : "Runs"}
        count={total.exact ? total.n.toLocaleString("en-US") : `${total.n.toLocaleString("en-US")}+`}
        meta="job runs as Prefect reports them · newest first"
        flush
        foot={page !== "bad" && page.rows.length > 0 && <Pager start={page.start} count={page.rows.length} total={total} next={page.next} prev={page.prev} noun="runs" />}
      >
        {page === "bad" ? (
          <PageGone bad noun="runs" />
        ) : page.emptyLater ? (
          <PageGone noun="runs" />
        ) : (
          <RunRows rows={page.rows} now={now} project={project} empty={<Empty title="No runs.">{tid !== undefined ? "This ticket has not run yet." : "Runs show here once torca starts one."}</Empty>} />
        )}
      </Card>
    </>
  );
}

/** Shown while a live page reads the copy. */
/** While a page loads: the app frame with a placeholder for the content (live-loading.tsx), not a blank screen. */
export function LiveLoading() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <LiveLoadingFrame />
    </Suspense>
  );
}
