/** Live ticket detail and Activity: same kit and slots as the mock screens, values from the copy. */
import { PeekLink } from "./peek";
import type { ReactNode } from "react";

import { Card, Empty, Facts, List, Mono, When } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";

import { getFeed, getTicket, type EventRow, type Group } from "./data-work";
import { PageGone, tryPage } from "./paged";
import { Pager } from "./pager";
import { sourceFacts } from "./facts";
import { TicketTextCards } from "./ticket-text";
import { TicketConsole } from "./ticket-console";
import { readTicketRuns } from "@/db/ticket-console";
import { withWorkspace } from "@/db/workspace";
import { iso, prNo, sourceOf, usdOf, word } from "./format";
import { LinkButton, LiveShell, RunRows, TabLinks, withProject } from "./screens";

/* ---------- small parts ---------- */

/** 44 px tall on phones, 24 px from 640 px up. */
const linkCls = "inline-flex min-h-11 items-center text-accent hover:underline sm:min-h-6";

function TicketLink({ id }: { id: number | null; project?: string }) {
  if (id === null) return <span className="text-ink-3">—</span>;
  return (
    <PeekLink kind="ticket" id={id} className={`num ${linkCls}`}>
      #{id}
    </PeekLink>
  );
}

function PrLink({ url }: { url: string | null }) {
  // only web links become links: the URL is data from outside the app
  if (!url || !/^https?:\/\//.test(url)) return undefined;
  return (
    <a className={linkCls} href={url} target="_blank" rel="noreferrer">
      {prNo(url)}
    </a>
  );
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : undefined);
const firstLine = (s: string | null) => s?.split("\n").find((l) => l.trim())?.trim();

/* ---------- events as text ---------- */

const kindWords: Record<string, string> = {
  state: "state",
  comment: "comment",
  flag: "flag",
  link: "link",
  claim: "claim",
  release: "release",
  "item.claimed": "claimed",
  "item.released": "released",
  "item.in_review": "in review",
  "item.blocked": "blocked",
  "job.submitted": "submitted",
  "job.finished": "finished",
  "landing.checked": "check",
  "landing.conflict": "conflict",
  "reconcile.pr_merged": "merged",
  "reconcile.report_missing": "no report",
  "watch.route_unserved": "unserved",
  "watch.route_served": "served",
};

/** "r2" from a job key such as "…:tickets:125:r2". */
const runOf = (jobKey: string | null) => jobKey?.match(/:(r\d+)$/)?.[1];

/** One plain-English sentence per event kind. */
export function eventText(e: EventRow): string {
  const d = e.data;
  const ticket = e.ticketId === null ? "a ticket" : `#${e.ticketId}`;
  const run = runOf(e.jobKey) ?? (num(d.run) !== undefined ? `r${d.run}` : undefined);
  const theRun = run ? `Run ${run} of ${ticket}` : `A run of ${ticket}`;
  const to = str(d.to) ? word(str(d.to)!) : undefined;
  const counted = str(d.counted) ? ` (counted as ${d.counted === "attempt" ? "an attempt" : `${d.counted}`})` : "";
  const because = firstLine(e.body) ? `: ${firstLine(e.body)}` : "";
  const branch = str(d.branch) ?? "an unnamed branch";
  const route = str(d.subject)?.replace(/^route:/, "") ?? "unnamed";
  switch (e.kind) {
    case "state":
      return `${ticket} moved ${str(d.from) ? `from ${word(str(d.from)!)} ` : ""}to ${to ?? "another state"}${because}`;
    case "comment":
      return `Comment on ${ticket}${because}`;
    case "flag":
      return `Flag on ${ticket}${because}`;
    case "link": {
      const cost = usdOf(num(d.cost_usd));
      const what = str(d.branch) ? `branch ${d.branch}` : (firstLine(e.body) ?? "a link");
      return `${ticket} linked to ${what}${cost ? `, ${cost}` : ""}`;
    }
    case "claim":
      return `${ticket} claimed${run ? ` for run ${run}` : ""}`;
    case "release":
      return `Claim on ${ticket} released${to ? `, now ${to}` : ""}${counted}${because}`;
    case "item.claimed":
      return `${theRun} claimed a work slot${str(d.project) ? ` in ${d.project}` : ""}`;
    case "item.released":
      return `${theRun} gave the ticket back${to ? ` as ${to}` : ""}${counted}`;
    case "item.in_review":
      return `${theRun} put the ticket in review${counted}`;
    case "item.blocked":
      return `${theRun} left the ticket blocked${counted}`;
    case "job.submitted": {
      const via = [str(d.runner) && `runner ${d.runner}`, str(d.route) && `route ${d.route}`].filter(Boolean).join(", ");
      return `${theRun} submitted${via ? ` with ${via}` : ""}`;
    }
    case "job.finished": {
      const cost = usdOf(num(d.cost_usd));
      const pr = prNo(str(d.pr_url) ?? null);
      const rest = [cost, pr && `PR ${pr}`].filter(Boolean).join(", ");
      return `${theRun} finished: ${str(d.outcome) ? word(str(d.outcome)!) : "no outcome"}${rest ? `, ${rest}` : ""}${str(d.host) ? ` on ${d.host}` : ""}`;
    }
    case "landing.checked":
      return `Landing check of ${branch}: ${str(d.result) ?? "no result"}`;
    case "landing.conflict": {
      const paths = Array.isArray(d.paths) ? d.paths.join(", ") : "";
      return `Landing check of ${branch}: conflict ${paths ? `in ${paths}` : "(files not named)"}`;
    }
    case "reconcile.pr_merged": {
      const pr = prNo(str(d.pr_url) ?? null);
      return `Pull request ${pr ? `${pr} ` : ""}of ${ticket} merged${to ? `, ticket ${to}` : ""}`;
    }
    case "reconcile.report_missing":
      return `A run of ${ticket} sent no report${str(d.detail) ? `: ${d.detail}` : ""}`;
    case "watch.route_unserved":
      return `No worker serves route ${route}`;
    case "watch.route_served":
      return `A worker serves route ${route} again`;
    default:
      return `${e.kind} on ${ticket}`;
  }
}

/**
 * The one event row: time · kind word · text · (ticket). Narrow: time, kind and ticket on the first line, text below.
 */
function EventLine({ e, now, ticket, children }: { e: EventRow; now: Date; ticket?: ReactNode; children: ReactNode }) {
  return (
    <div
      className={`grid grid-cols-[6rem_minmax(0,1fr)_auto] items-start gap-x-3 px-4 py-2.5 text-[13px] ${
        ticket ? "@[700px]:grid-cols-[6rem_6.5rem_minmax(0,1fr)_4rem]" : "@[700px]:grid-cols-[6rem_6.5rem_minmax(0,1fr)]"
      }`}
    >
      <span className="leading-6 text-ink-3">
        <When iso={iso(e.ts)} now={now.toISOString()} />
      </span>
      <span className="truncate leading-6 font-medium text-ink-2" title={e.kind}>
        {kindWords[e.kind] ?? e.kind}
      </span>
      <div className="col-span-3 row-start-2 min-w-0 leading-6 @[700px]:col-span-1 @[700px]:row-start-auto">{children}</div>
      {/* the negative margin keeps a 44 px target from making the first line taller on phones */}
      {ticket && <span className="col-start-3 row-start-1 -my-2.5 text-right sm:my-0 @[700px]:col-start-auto @[700px]:row-start-auto">{ticket}</span>}
    </div>
  );
}

/** Long text: the first lines, then all of it on demand. */
function Clamped({ text }: { text: string }) {
  const long = text.length > 240 || text.split("\n").length > 4;
  const body = "break-words whitespace-pre-wrap";
  if (!long) return <div className={body}>{text}</div>;
  return (
    <details className="group">
      <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
        <span className={`${body} line-clamp-4 group-open:hidden`}>{text}</span>
        <span className="inline-flex min-h-11 items-center font-medium text-accent group-open:hidden @[700px]:min-h-6">Show all</span>
        <span className="hidden min-h-11 items-center font-medium text-accent group-open:inline-flex @[700px]:min-h-6">Show less</span>
      </summary>
      <div className={body}>{text}</div>
    </details>
  );
}

/* ---------- ticket detail ---------- */

export async function LiveTicket({ id, project, runsCursor, historyCursor, consoleRun }: { id: string; project?: string; runsCursor?: string; historyCursor?: string; consoleRun?: string }) {
  const n = /^\d{1,9}$/.test(id) ? Number(id) : null;
  const data = n === null ? null : await getTicket(n, { runsCursor, historyCursor });
  const t = data?.ticket;
  // the runs of this ticket only, on its own Bridge: the console offers nothing else
  const consoleRuns = data ? await withWorkspace((ws) => readTicketRuns(ws, data.ticket.id, data.ticket.bridgeId)) : [];
  const back = withProject("/tickets", project);
  return (
    <LiveShell
      page="Tickets"
      project={project}
      picker={false}
      title={t?.title ?? "Ticket"}
      sub={
        t && (
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge word={word(t.state)} />
            <span>
              #{t.id} · {t.project} · priority {t.priority ?? "—"}
            </span>
          </span>
        )
      }
      actions={<LinkButton href={back}>All tickets</LinkButton>}
    >
      {(now) => {
        if (!data)
          return (
            <Empty title="No such ticket in the copy." action={<LinkButton href={back}>All tickets</LinkButton>}>
              The copy holds the tickets `torca tickets` lists on the Bridge; none has the id “{id}”.
            </Empty>
          );
        const { ticket, text, after, runs, runsTotal, history, historyTotal, branch } = data;
        return (
          <div className="@container">
            <div className="grid grid-cols-1 items-start gap-4 @[1000px]:grid-cols-[minmax(0,1fr)_22rem]">
              {/* the text: first on every ticket, full width */}
              <div className="order-first min-w-0 @[1000px]:col-span-2">
                <TicketTextCards shared={text.shared} body={text.body} summary={text.summary} />
              </div>
              {/* the console of this ticket's runs only, full width, after the Runs card */}
              <div className="order-2 min-w-0 @[1000px]:order-2 @[1000px]:col-span-2">
                <TicketConsole ticketId={ticket.id} bridgeId={ticket.bridgeId} initial={consoleRun} runs={consoleRuns.map((r) => ({ jobKey: r.jobKey, label: r.number ? `r${r.number}` : "run", state: r.state, host: r.host, startedAt: r.started ? r.started.toISOString() : null, tookS: r.durationS }))} />
              </div>
              {/* full width: the run row needs more than the history column to keep its names */}
              <div className="order-2 min-w-0 @[1000px]:order-1 @[1000px]:col-span-2">
                <Card
                  title="Runs"
                  count={runsTotal.n}
                  meta={runsTotal.n < ticket.runs ? `of ${ticket.runs}; the copy no longer lists the rest` : "newest first"}
                  flush
                  foot={runs !== "bad" && runs.rows.length > 0 && <Pager param="runs" start={runs.start} count={runs.rows.length} total={runsTotal} next={runs.next} prev={runs.prev} noun="runs" />}
                >
                  {runs === "bad" ? (
                    <PageGone bad param="runs" noun="runs" />
                  ) : runs.emptyLater ? (
                    <PageGone param="runs" noun="runs" />
                  ) : (
                    <RunRows rows={runs.rows} now={now} project={project} empty={<Empty title="No runs in the copy.">{ticket.runs ? "The copy holds the runs the Bridge sends." : "A run shows here once torca starts one for this ticket."}</Empty>} />
                  )}
                </Card>
              </div>
              <div className="order-3 min-w-0 @[1000px]:order-2">
                <Card
                  title="History"
                  count={historyTotal.n}
                  meta="newest first"
                  flush
                  foot={history !== "bad" && history.rows.length > 0 && <Pager param="history" start={history.start} count={history.rows.length} total={historyTotal} next={history.next} prev={history.prev} noun="entries" />}
                >
                  {history === "bad" ? (
                    <PageGone bad param="history" noun="entries" />
                  ) : history.rows.length ? (
                    <List>
                      {history.rows.map((e) => (
                        <EventLine key={`${e.bridgeId}:${e.source}:${e.id}`} e={e} now={now}>
                          <Clamped text={e.kind === "state" ? eventText(e) : e.body || "—"} />
                        </EventLine>
                      ))}
                    </List>
                  ) : history.emptyLater ? (
                    <PageGone param="history" noun="entries" />
                  ) : (
                    <div className="px-4 py-4">
                      <Empty title="No history yet.">The copy has no flag, comment or state change for this ticket.</Empty>
                    </div>
                  )}
                </Card>
              </div>
              <Card title="Facts" className="order-1 @[1000px]:order-3">
                <Facts
                  items={[
                    { label: "Runs", value: `${ticket.runs}` },
                    { label: "Attempts", value: `${ticket.attempts}` },
                    { label: "Cost so far", value: usdOf(ticket.costUsd) },
                    { label: "Branch", value: branch ? <Mono>{branch}</Mono> : undefined, title: branch ?? undefined },
                    { label: "PR", value: PrLink({ url: ticket.prUrl }) },
                    ...sourceFacts({ source: sourceOf(ticket), group: ticket.group, release: ticket.release }),
                    {
                      label: "After",
                      value: ticket.afterIds.length ? (
                        <span className="flex flex-wrap gap-x-3 whitespace-normal">
                          {ticket.afterIds.map((a) => {
                            const dep = after.find((x) => x.id === a);
                            return (
                              <PeekLink key={a} kind="ticket" id={a} className={linkCls} title={dep?.title}>
                                #{a}
                                {dep ? ` (${word(dep.state)})` : ""}
                              </PeekLink>
                            );
                          })}
                        </span>
                      ) : undefined,
                    },
                    { label: "Created", value: <When iso={iso(ticket.createdAt)} now={now.toISOString()} /> },
                    { label: "Updated", value: <When iso={iso(ticket.updatedAt)} now={now.toISOString()} /> },
                  ]}
                />
              </Card>
            </div>
          </div>
        );
      }}
    </LiveShell>
  );
}

/* ---------- activity ---------- */

const tabs: { label: string; group?: Group }[] = [
  { label: "All" },
  { label: "Runs", group: "runs" },
  { label: "Tickets", group: "tickets" },
  { label: "Landing", group: "landing" },
  { label: "Watch", group: "watch" },
];

function activityHref(project: string | undefined, group?: Group) {
  return withProject(group ? `/tickets?tab=events&group=${group}` : "/tickets?tab=events", project);
}

/** The Events tab of Tickets (what was Activity): what happened on the Bridge, newest first, from Bridge events and ticket events. */
export async function EventsTab({ group, cursor, project, now }: { group?: Group; cursor?: string; project?: string; now: Date }) {
  const res = await tryPage(getFeed({ group, project, cursor }));
        const rows = res === "bad" ? [] : res.page.rows;
        return (
          <>
            <div>
              <TabLinks
                label="Event group"
                current={tabs.find((t) => t.group === group)!.label}
                items={tabs.map((t) => ({ label: t.label, href: activityHref(project, t.group) }))}
              />
            </div>
            <Card
              title="Events"
              count={res === "bad" ? undefined : res.total.exact ? res.total.n.toLocaleString("en-US") : `${res.total.n.toLocaleString("en-US")}+`}
              meta="newest first"
              flush
              foot={res !== "bad" && rows.length > 0 && <Pager start={res.page.start} count={rows.length} total={res.total} next={res.page.next} prev={res.page.prev} noun="events" />}
            >
              {res === "bad" ? (
                <PageGone bad noun="events" />
              ) : rows.length ? (
                <List>
                  {rows.map((e) => {
                    const text = eventText(e);
                    return (
                      <EventLine key={`${e.bridgeId}:${e.source}:${e.id}`} e={e} now={now} ticket={<TicketLink id={e.ticketId} project={project} />}>
                        <div className="line-clamp-2 break-words" title={text}>
                          {text}
                        </div>
                      </EventLine>
                    );
                  })}
                </List>
              ) : res.page.emptyLater ? (
                <PageGone noun="events" />
              ) : (
                <div className="px-4 py-4">
                  <Empty title="No events here." action={<LinkButton href={activityHref(undefined)}>All events</LinkButton>}>
                    {group === "watch" && project ? "Watch events belong to no ticket, so no project has them." : "The copy has no event for this filter."}
                  </Empty>
                </div>
              )}
            </Card>
          </>
        );
}
