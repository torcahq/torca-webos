/**
 * Live (`/`): what is happening now, on one screen. Top to bottom: the slot tiles of every machine (or, with
 * `?view=map`, the map of the same data), what runs, what starts next and why the rest waits, what needs a person,
 * the latest runs, and the board "between ready and done". One side panel serves all of it (`?open=`).
 */
import { cookies } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";

import { NextLoading } from "@/screens/queues";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, sizeOf } from "@/db/needs-window";
import { Card, Empty } from "@/ui/kit";

import { getActiveRuns, getNeedsPage, getPush, getRuns, getToday } from "./data";
import { usdOf } from "./format";
import { NeedsRows } from "./needs-rows";
import { PageNav } from "./page-nav";
import { NextSection, type NextQuery } from "./queues-live";
import { LinkButton, LiveShell, NEEDS_SIZE_COOKIE, RunRows, TabLinks, withProject } from "./screens";
import { BoardSection, MapSection } from "./watch";

export type NowQuery = {
  project?: string;
  /** `map` draws the map in place of the machines' slot tiles */
  view?: string;
  open?: string;
  next: NextQuery;
  needs: { page?: string; size?: string };
};

/** The view toggle's addresses keep the project, the queue and the open record. */
export function nowHref(q: Pick<NowQuery, "project" | "open"> & { queue?: string }, view?: string) {
  const p = new URLSearchParams();
  if (q.project) p.set("project", q.project);
  if (q.queue) p.set("queue", q.queue);
  if (view) p.set("view", view);
  if (q.open) p.set("open", q.open);
  const s = p.toString();
  return s ? `/?${s}` : "/";
}

export async function LiveNow({ project, view, open, next, needs: nq }: NowQuery) {
  await connection(); // per request, before reading the workspace's settings
  const push = await getPush().catch(() => null); // no workspace yet: LiveShell says why
  const sizeInUrl = sizeOf(nq.size);
  const size = sizeInUrl ?? sizeOf((await cookies()).get(NEEDS_SIZE_COOKIE)?.value) ?? DEFAULT_PAGE_SIZE;
  const map = view === "map";
  const here = { project, queue: next.queue, open };
  // what is open in the side panel is what the map highlights
  const host = open?.startsWith("host-") ? open.slice(5) : undefined;
  const ticket = open?.startsWith("ticket-") ? Number.parseInt(open.slice(7), 10) : undefined;
  return (
    <LiveShell
      page="Live"
      project={project}
      queue={next.queue}
      title="Live"
      sub={`What torca is handling now · pushed by the Bridge${push ? ` ${push.every}` : ""}`}
      keep={{ needs_size: sizeInUrl ? String(sizeInUrl) : undefined, queue: next.queue, view: map ? "map" : undefined }}
      actions={
        <TabLinks
          label="View"
          current={map ? "Map" : "Machines"}
          items={[
            { label: "Machines", href: nowHref(here) },
            { label: "Map", href: nowHref(here, "map") },
          ]}
        />
      }
    >
      {async (now) => {
        const [active, needs, today, recent] = await Promise.all([getActiveRuns(project), getNeedsPage({ project, page: nq.page, size }), getToday(project), getRuns(8, project)]);
        const P = (h: string) => withProject(h, project);
        const needsN = needs.total;
        const top = map ? <MapSection now={now} project={project} host={host} ticket={ticket} bridge={open?.startsWith("bridge-")} /> : undefined;
        const runs = (
          <Card
            title="Running now"
            count={active.length}
            meta={`runs Prefect has not finished · today ${today.runsToday} runs, ${today.ok} ok, ${today.failed} not ok · cost ${usdOf(today.costUsd) ?? "—"} (${today.costTickets} tickets) · since 00:00 UTC`}
            flush
          >
            <RunRows
              rows={active}
              now={now}
              project={project}
              empty={<Empty title="Nothing is running." action={<LinkButton href={P("/tickets?tab=runs")}>Recent runs</LinkButton>}>No run is in progress. New work starts here as soon as a worker claims it.</Empty>}
            />
          </Card>
        );
        const needsCard = (
          <Card
            title="Needs you"
            meta={`${needs.blocked} blocked · ${needs.held} held`}
            actions={needsN ? <LinkButton href={P("/tickets?state=needs")}>Show more</LinkButton> : undefined}
            flush
            foot={needsN > 0 && <PageNav page={needs.page} pages={needs.pages} size={needs.size} sizes={PAGE_SIZES} total={needsN} noun="tickets" pageParam="needs_page" sizeParam="needs_size" remember={NEEDS_SIZE_COOKIE} />}
          >
            {needs.rows.length ? (
              <NeedsRows rows={needs.rows} now={now} size={needs.size} />
            ) : (
              <div className="px-4 py-4">
                <Empty title="Nothing is waiting for you.">No ticket is blocked or held for approval.</Empty>
              </div>
            )}
          </Card>
        );
        return (
          <div className="@container grid grid-cols-1 gap-4">
            <Suspense fallback={<NextLoading />}>
              <NextSection now={now} project={project} q={next} top={top} runs={runs} needs={needsCard} />
            </Suspense>
            <Card title="Latest runs" count={recent.length} actions={<LinkButton href={P("/tickets?tab=runs")}>All runs</LinkButton>} flush>
              <RunRows rows={recent} now={now} project={project} empty={<Empty title="No runs yet.">Runs show here once torca starts one.</Empty>} />
            </Card>
            <Suspense fallback={<NextLoading />}>
              <BoardSection now={now} project={project} />
            </Suspense>
          </div>
        );
      }}
    </LiveShell>
  );
}
