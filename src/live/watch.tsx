/**
 * Watch screens: Live map, Pipeline and Timeline, read from the copy the Bridge pushes.
 * Same layout and kit as the mocks in src/screens/map.tsx and src/screens/flow.tsx. Server components only.
 */
import { Card, Empty, Key, StageTrack, When } from "@/ui/kit";
import { PhaseLegend } from "@/ui/phases";
import { StatusBadge, toneOf } from "@/ui/status";

import { ACTIVE_RUN, getActiveRuns, getHosts, getPush, getSync, getTicketCounts, type RunRow } from "./data";
import { ASIDE, FLOW, RANGES, getForge, getOldestRun, getPipeline, getTimeline, type PipeTicket, type Range } from "./data-watch";
import { getQueues } from "./data-queues";
import { ageS, iso, runName, setId, stageOf, word } from "./format";
import { WAITING_FOR_MACHINE } from "./row-map";
import { Schematic, bridgeWord, runStage, short, type MapData } from "./map-schematic";
import { PeekLink } from "./peek";
import { LinkButton, hostWord, withProject } from "./screens";
import { isOpen } from "./queues-map";

/* =====================================================================================================================
 * Live map
 * ===================================================================================================================*/

/** The same map as a list, for narrow space: the Bridge, then each host, then its busy slots. */
function MapList({ m, now }: { m: MapData; now: Date }) {
  const bw = bridgeWord(m);
  return (
    <div className="grid gap-3">
      <div className="rounded-[10px] bg-sunken p-3 text-[13px]">
        <div className="flex min-w-0 items-center gap-2 font-medium">
          <StatusBadge word={bw} /> <span className="truncate">Bridge {m.bridgeName}</span>
        </div>
        <p className="mt-1 text-ink-2">
          {m.copyAge === null ? "waiting for the first copy" : `copied ${short(m.copyAge)} ago`} · {m.counts.ready ?? 0} ready · {m.running} running of {m.slots} slots · {m.counts.in_review ?? 0} in review
          {m.noHost.length ? ` · ${m.noHost.length} wait for a machine` : ""}
        </p>
      </div>
      {m.hosts.map((h) => {
        const runs = m.runsOn(h.name);
        return (
          <PeekLink
            key={h.name}
            kind="host"
            id={setId(h.name)}
            className={`block rounded-[10px] bg-sunken p-3 text-[13px] hover:bg-rule ${h.name === m.selected ? "ring-2 ring-accent" : ""}`}
          >
            <div className="flex min-h-6 items-center gap-2">
              <StatusBadge word={hostWord(h)} />
              <span className="min-w-0 truncate font-medium">{h.name}</span>
              <span className="num ml-auto shrink-0 text-ink-3">
                {runs.length} of {h.slotsLimit}
              </span>
            </div>
            <div className="mt-2 grid gap-1.5">
              {runs.map((r, s) => (
                <SlotLine key={r.jobKey} n={s + 1} run={r} now={now} dim={!!m.project && runName(r).project !== m.project} selected={r.ticketId !== null && r.ticketId === m.pickedTicket} />
              ))}
              <div className="grid grid-cols-[3.25rem_minmax(0,1fr)] gap-2 text-ink-3">
                <span>{runs.length ? "others" : "slots"}</span>
                <span className="num">{Math.max(0, h.slotsLimit - runs.length)} free</span>
              </div>
            </div>
          </PeekLink>
        );
      })}
    </div>
  );
}

/** A busy slot as a line: slot n · #ticket project · stage · time. Same in the list and the side panel. */
function SlotLine({ n, run: r, now, dim, selected }: { n: number; run: RunRow; now: Date; dim: boolean; selected?: boolean }) {
  const st = stageOf(r.phase);
  const name = runName(r);
  return (
    <div className={`grid grid-cols-[3.25rem_minmax(0,1fr)] items-center gap-2 text-[13px] ${dim ? "opacity-40" : ""} ${selected ? "rounded-[7px] ring-2 ring-accent" : ""}`} title={`${name.title ?? r.jobKey}${dim ? " · other project" : ""}`}>
      <span className="text-ink-3">slot {n}</span>
      <span className="grid min-w-0 gap-0.5">
        <span className="min-w-0 truncate">
          <span className="num font-medium">{name.key}</span> <span className="text-ink-2">{name.project ?? "—"}</span>{" "}
          <span className="num text-ink-3">· {short(ageS(r.started, now)) ?? "—"}</span>
        </span>
        {st ? <StageTrack stage={st.stage} /> : <span className="text-[12px] text-ink-2">{runStage(r)}</span>}
      </span>
    </div>
  );
}

/** The map as a view of Live: the same card the Machines section is, drawn as the Bridge, its hosts and GitHub. */
export async function MapSection({ now, project, host, ticket, bridge }: { now: Date; project?: string; host?: string; ticket?: number; bridge?: boolean }) {
  const [sync, hostRows, active, counts, queueRows, forge] = await Promise.all([getSync(), getHosts(), getActiveRuns(), getTicketCounts(project), getQueues(), getForge(now, project)]);
  const copyAge = sync && sync.syncedAt.getTime() > 0 ? ageS(sync.syncedAt, now) : null;
  const live = hostRows.filter((h) => !h.stale);
  const mine = project ? active.filter((r) => r.project === project) : active;
  const m: MapData = {
    workspace: sync?.orgId ?? hostRows[0]?.orgId ?? "",
    bridgeName: sync?.bridge ?? "home",
    bridgeId: sync?.bridgeId ?? null,
    push: sync?.push ?? (await getPush()),
    copyAge,
    copyFailed: !!sync?.lastError,
    hosts: hostRows,
    runsOn: (name) => active.filter((r) => r.host === name),
    noHost: mine.filter((r) => !r.host),
    counts,
    running: mine.filter((r) => r.host).length,
    slots: live.reduce((n, h) => n + h.slotsLimit, 0),
    queues: queueRows.filter(isOpen).map((q) => ({ name: q.name, ready: q.ready })),
    forge,
    project,
    selected: host,
    pickedTicket: ticket,
    pickedBridge: bridge,
  };
  return (
    <div className="@container">
      <Card
        title={`Bridge ${m.bridgeName} and its hosts`}
        meta={
          <>
            copy of <When iso={iso(sync?.syncedAt)} now={now.toISOString()} />
            <span className="hidden @[700px]:inline"> · dots move the way each call goes{project ? " · runs of other projects dimmed" : ""}</span>
          </>
        }
        actions={
          <span className="hidden flex-wrap gap-3 @[1000px]:flex">
            <Key color="var(--color-good)" label="connected: slow dots = polling" />
            <Key color="var(--color-working)" label="fast dots = work moving" />
            <Key color="var(--color-wrong)" label="disconnected" dashed />
          </span>
        }
      >
        {hostRows.length ? (
          <>
            <div className="hidden @[820px]:block">
              <PhaseLegend />
              <Schematic m={m} now={now} />
            </div>
            <div className="@[820px]:hidden">
              <MapList m={m} now={now} />
            </div>
          </>
        ) : (
          <Empty title="No host has reported.">Hosts join with torca worker join; they show on the map after their first report.</Empty>
        )}
      </Card>
    </div>
  );
}

/* =====================================================================================================================
 * Pipeline
 * ===================================================================================================================*/

const BY_STATE = "time from entering this state to the next state change, last 7 days";
const COLUMN: Record<string, { label: string; when: string; empty: string; how: string }> = {
  ready: { label: "ready", when: "now", empty: "Nothing waits for a slot.", how: BY_STATE },
  claimed: { label: "claimed", when: "now", empty: "No ticket is being picked up.", how: "time from the claim to the run's start, runs of the last 7 days" },
  running: { label: "running", when: "now", empty: "Nothing runs now.", how: "run time of ended runs that started in the last 7 days" },
  in_review: { label: "in review", when: "now", empty: "No PR waits for review.", how: BY_STATE },
  done: { label: "done today", when: "since 00:00 UTC", empty: "Nothing finished today yet.", how: "done is the last state" },
};
const SHOW = 6;

/** A ticket in a column: number, project and time in the state; title clamped; where it is (stage, state or flag). */
function TicketChip({ t, now }: { t: PipeTicket; now: Date; project?: string }) {
  const st = t.column === "running" ? stageOf(t.run?.phase ?? null) : null;
  const w = word(t.state);
  const tone = toneOf(w);
  const flag = t.flags.length ? t.flags[t.flags.length - 1] : null;
  return (
    <PeekLink
      kind="ticket"
      id={t.id}
      className="grid gap-0.5 rounded-[8px] px-2 py-1.5 text-[12.5px] hover:brightness-[0.97]"
      style={{ background: tone.bg }}
      title={`#${t.id} ${t.title} · ${t.project} · ${w}${flag ? ` · ${flag}` : ""}`}
    >
      <span className="flex min-w-0 items-baseline gap-1.5">
        <span className="num shrink-0 font-semibold">#{t.id}</span>
        <span className="min-w-0 truncate text-[11.5px] text-ink-3">{t.project}</span>
        <span className="ml-auto shrink-0 text-[11.5px] text-ink-3">{t.since ? <When iso={iso(t.since)} now={now.toISOString()} /> : <When iso={iso(t.updatedAt)} now={now.toISOString()} />}</span>
      </span>
      <span className="line-clamp-2 min-h-[2lh] leading-snug">{t.title}</span>
      <span className="flex min-h-5 min-w-0 items-center text-[11.5px]" style={{ color: tone.fg }}>
        {st ? <StageTrack stage={st.stage} /> : <span className="truncate">{flag && (t.state === "blocked" || t.state === "held") ? flag : t.state === "claimed" && t.run ? (t.run.host ? word(t.run.phase ?? "claimed") : WAITING_FOR_MACHINE) : w}</span>}
      </span>
    </PeekLink>
  );
}

function Column({ i, state, rows, total, median, now, project }: { i: number; state: string; rows: PipeTicket[]; total: number; median?: { medianS: number; n: number }; now: Date; project?: string }) {
  const c = COLUMN[state] ?? { label: word(state), when: "now", empty: `No ${word(state)} ticket.`, how: BY_STATE };
  const more = total - Math.min(rows.length, SHOW);
  return (
    <div className="grid min-w-0 content-start gap-2 p-3">
      <div className="flex items-center gap-1.5">
        {i > 0 && <span className="num grid size-5 shrink-0 place-items-center rounded-full bg-sunken text-[11px] text-ink-3">{i}</span>}
        <span className="truncate text-[13px] font-medium">{c.label}</span>
      </div>
      <div className="flex items-baseline gap-2">
        <span className="num text-[24px] leading-none font-semibold">{total}</span>
        <span className="text-[12px] text-ink-3">{c.when}</span>
      </div>
      <div className="truncate text-[12px] text-ink-2" title={`median: ${c.how}`}>
        {state === "done" ? (
          <span className="text-ink-3">final state</span>
        ) : median ? (
          <>
            median <span className="num font-medium text-ink">{short(median.medianS)}</span> <span className="text-ink-3">· n = {median.n}, 7 d</span>
          </>
        ) : (
          <span className="text-ink-3">median — · no moves in 7 d</span>
        )}
      </div>
      <div className="mt-1 grid gap-1.5">
        {rows.slice(0, SHOW).map((t) => (
          <TicketChip key={t.id} t={t} now={now} project={project} />
        ))}
        {rows.length === 0 && <span className="text-[12px] text-ink-3">{c.empty}</span>}
        {more > 0 && (
          <div>
            <LinkButton href={withProject(`/tickets?state=${state}`, project)}>{more} more</LinkButton>
          </div>
        )}
      </div>
    </div>
  );
}

/** "Between ready and done": where every ticket is, as a section of Live. */
export async function BoardSection({ now, project }: { now: Date; project?: string }) {
        const { tickets, medians, stateCounts } = await getPipeline(now, project);
        const by = (s: string) => tickets.filter((t) => t.column === s);
        // claimed and running are read in full (a claimed ticket can sit in the running column); the rest are counted in SQL
        const nOf = (s: string) => (s === "claimed" || s === "running" ? by(s).length : (stateCounts[s] ?? 0));
        const aside = tickets.filter((t) => (ASIDE as readonly string[]).includes(t.state));
        const asideN = ASIDE.reduce((n, s) => n + nOf(s), 0);
        const flowN = FLOW.reduce((n, s) => n + nOf(s), 0) - nOf("done");
  return (
    <section aria-label="Between ready and done" className="@container grid grid-cols-1 gap-4">
            <h2 className="text-[15px] font-semibold">Between ready and done</h2>
            <p className="-mt-3 text-[12.5px] text-ink-3">counts now · time in state is the median of the last 7 days of state changes</p>
            <div className="grid items-start gap-4 @[1200px]:grid-cols-[minmax(0,1fr)_17rem]">
              <Card title="Moving" count={flowN} meta="tickets not yet done · done today on the right" flush className="overflow-hidden">
                <div className="grid divide-y divide-rule border-t border-rule @[760px]:grid-cols-5 @[760px]:divide-x @[760px]:divide-y-0">
                  {FLOW.map((s, i) => (
                    <Column key={s} i={i + 1} state={s} rows={by(s)} total={nOf(s)} median={medians[s]} now={now} project={project} />
                  ))}
                </div>
              </Card>
              <Card title="Blocked or held" count={asideN} meta="aside, waiting for a person" flush>
                <div className="grid border-t border-rule">
                  {aside.length ? (
                    <div className="grid content-start gap-1.5 p-3">
                      {aside.slice(0, SHOW * 2).map((t) => (
                        <TicketChip key={t.id} t={t} now={now} project={project} />
                      ))}
                      {asideN > SHOW * 2 && (
                        <div>
                          <LinkButton href={withProject("/tickets?state=blocked", project)}>{asideN - SHOW * 2} more</LinkButton>
                        </div>
                      )}
                    </div>
                  ) : (
                    <p className="p-3 text-[12.5px] text-ink-3">No ticket is blocked or held. Tickets land here when a run fails or needs approval.</p>
                  )}
                  <div className="grid gap-1 border-t border-rule p-3 text-[12px] text-ink-2">
                    {ASIDE.map((s) => (
                      <span key={s} className="flex justify-between gap-2">
                        <span>
                          {s} · <span className="num">{nOf(s)}</span> now
                        </span>
                        <span className="num text-ink-3">{medians[s] ? `median ${short(medians[s].medianS)}, n = ${medians[s].n}` : "median —"}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </Card>
            </div>
    </section>
  );
}

/* =====================================================================================================================
 * Timeline
 * ===================================================================================================================*/

type TRun = Awaited<ReturnType<typeof getTimeline>>[number];
const RANGE_LABEL: Record<Range, string> = { "6h": "6 h", "24h": "24 h", "7d": "7 d" };
const TICK: Record<Range, number> = { "6h": 3_600_000, "24h": 3 * 3_600_000, "7d": 86_400_000 };

/** Outcome of a run as a status word, the glyph drawn on its bar, and whether the bar is striped. */
function outcome(state: string) {
  if (ACTIVE_RUN.includes(state)) return { word: state === "running" ? "running" : word(state), glyph: "▸", striped: false, key: "running" };
  if (state === "completed") return { word: "done", glyph: "✓", striped: false, key: "done" };
  if (state === "failed" || state === "crashed") return { word: state, glyph: "✕", striped: true, key: "failed" };
  return { word: word(state), glyph: "–", striped: false, key: "ended" };
}

const tickLabel = (t: number, r: Range) => {
  const d = new Date(t);
  return r === "7d" ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) : `${String(d.getUTCHours()).padStart(2, "0")}:00`;
};

/** Runs that overlap in time go on separate lanes of their host (lanes are not slots). */
function pack(rows: { from: number; to: number; r: TRun }[]) {
  const ends: number[] = [];
  const out: { lane: number; from: number; to: number; r: TRun }[] = [];
  for (const b of rows) {
    let lane = ends.findIndex((e) => e <= b.from);
    if (lane < 0) lane = ends.push(0) - 1;
    ends[lane] = b.to;
    out.push({ ...b, lane });
  }
  return { bars: out, lanes: Math.max(1, ends.length) };
}

export async function TimelineTab({ project, range: rangeIn, now }: { project?: string; range?: string; now: Date }) {
  const range: Range = rangeIn && rangeIn in RANGES ? (rangeIn as Range) : "24h";
  const span = RANGES[range];
  const to = now.getTime();
  const from = to - span;
  const [rows, hostRows, oldest] = await Promise.all([getTimeline(new Date(from), now, project), getHosts(), getOldestRun()]);

  const bars = rows.map((r) => {
    const start = r.started!.getTime();
    const end = ACTIVE_RUN.includes(r.state) ? to : start + (r.durationS ?? 0) * 1000;
    return { from: Math.max(start, from), to: Math.min(Math.max(end, start), to), r };
  });
  const names = [...new Set([...hostRows.map((h) => h.name), ...rows.map((r) => r.host ?? "no host")])];
  const limitOf = new Map(hostRows.map((h) => [h.name, h.slotsLimit]));
  const lanes = names.map((name) => {
    const mine = bars.filter((b) => (b.r.host ?? "no host") === name);
    const host = hostRows.find((h) => h.name === name);
    return { name, host, ...pack(mine), mine };
  });

  const ticks: number[] = [];
  for (let t = Math.ceil(from / TICK[range]) * TICK[range]; t < to - span * 0.06; t += TICK[range]) ticks.push(t);
  const pct = (t: number) => ((t - from) / span) * 100;

  const total = rows.length;
  const ok = rows.filter((r) => r.state === "completed").length;
  const running = rows.filter((r) => ACTIVE_RUN.includes(r.state)).length;
  const failed = rows.filter((r) => r.state === "failed" || r.state === "crashed").length;
  const short_ = oldest && oldest.getTime() > from;

  return (
    <div className="@container">
      <Card
        flush
        title="Runs by host"
        meta={
          <>
            {total} runs
            <span className="hidden @[700px]:inline">
              {" "}
              · {ok} succeeded · {failed} failed · {running} running · last {RANGE_LABEL[range]} to <span className="num">{now.toISOString().slice(11, 16)} UTC</span>
            </span>
          </>
        }
        actions={
          <span className="hidden flex-wrap gap-3 @[960px]:flex">
            <Key color="var(--color-good)" label="✓ succeeded" />
            <Key color="var(--color-wrong)" label="✕ failed or crashed (striped)" />
            <Key color="var(--color-working)" label="▸ running" />
            <Key color="var(--color-ended)" label="– cancelled" />
          </span>
        }
      >
        {short_ && (
          <p className="border-t border-rule px-4 py-2 text-[12.5px] text-ink-3">
            The copy keeps runs of about the last day: the oldest it has started <When iso={iso(oldest)} now={now.toISOString()} />.
          </p>
        )}
        <div className="border-t border-rule">
          <div className="px-4 pt-2 pb-4">
            <div className="grid grid-cols-1 border-b border-rule pb-1 text-[11px] text-ink-3 @[640px]:grid-cols-[8.5rem_minmax(0,1fr)]">
              <span className="hidden @[640px]:block" />
              <div className="relative h-4">
                {ticks.map((t, i) => (
                  <span
                    key={t}
                    className={`num absolute -translate-x-1/2 whitespace-nowrap ${ticks.length > 6 && i % 2 ? "hidden @[640px]:inline" : ""}`}
                    style={{ left: `${pct(t)}%` }}
                  >
                    {tickLabel(t, range)}
                  </span>
                ))}
                <span className="absolute right-0 font-medium text-accent">now</span>
              </div>
            </div>
            {lanes.map((l) => {
              const n = l.mine.length;
              const k = l.mine.filter((b) => b.r.state === "completed").length;
              return (
                <div key={l.name} className="grid grid-cols-1 gap-1 border-b border-rule py-2 @[640px]:grid-cols-[8.5rem_minmax(0,1fr)] @[640px]:gap-0">
                  <div className="flex min-w-0 items-baseline gap-2 pr-2 @[640px]:block">
                    <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
                      {l.host && <Dot2 word={hostWord(l.host)} />}
                      <span className="truncate">{l.name}</span>
                    </div>
                    <div className="num text-[11.5px] text-ink-3">
                      {n} runs · {k} ok
                    </div>
                  </div>
                  <div className="relative grid gap-1">
                    {ticks.map((t) => (
                      <span key={t} className="absolute inset-y-0 border-l border-rule" style={{ left: `${pct(t)}%` }} />
                    ))}
                    <span className="absolute inset-y-0 right-0 border-r-2 border-accent" />
                    {Array.from({ length: l.lanes }).map((_, lane) => (
                      <div key={lane} className="relative h-7">
                        {lane === 0 && n === 0 && <span className="absolute inset-y-1 left-1 z-10 flex items-center bg-surface px-1 text-[12px] text-ink-3">no runs in this range</span>}
                        {l.bars
                          .filter((b) => b.lane === lane)
                          .map((b) => (
                            <Bar key={b.r.jobKey} b={b} left={pct(b.from)} width={((b.to - b.from) / span) * 100} project={project} />
                          ))}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      <div className="mt-4 grid items-start gap-4 @[700px]:grid-cols-2 @[1200px]:grid-cols-4">
        {lanes.map((l) => {
          const limit = limitOf.get(l.name);
          const busyS = l.mine.reduce((s, b) => s + (b.to - b.from) / 1000, 0);
          const busy = limit ? Math.round((busyS / ((limit * span) / 1000)) * 100) : null;
          const ended = l.mine.filter((b) => !ACTIVE_RUN.includes(b.r.state));
          const k = ended.filter((b) => b.r.state === "completed").length;
          return (
            <Card key={l.name} title={l.name} actions={l.host ? <StatusBadge word={hostWord(l.host)} /> : undefined}>
              <div className="grid grid-cols-3 gap-2 text-[12px] text-ink-3">
                <div title={limit ? `run time in range over ${limit} slots × ${RANGE_LABEL[range]}` : "no slot limit known"}>
                  <div className="num text-[18px] font-semibold text-ink">{busy === null ? "—" : `${busy}%`}</div>
                  busy, {RANGE_LABEL[range]}
                </div>
                <div>
                  <div className="num text-[18px] font-semibold text-ink">{l.mine.length}</div>
                  runs
                </div>
                <div>
                  <div className="num text-[18px] font-semibold text-ink">{ended.length ? `${k} of ${ended.length}` : "—"}</div>
                  ok, ended runs
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

const Dot2 = ({ word: w }: { word: string }) => <span aria-hidden className="inline-block size-2 shrink-0 rounded-full" style={{ background: toneOf(w).fg }} />;

function Bar({ b, left, width }: { b: { from: number; to: number; r: TRun }; left: number; width: number; project?: string }) {
  const r = b.r;
  const o = outcome(r.state);
  const name = runName(r);
  const tone = toneOf(o.word);
  const took = Math.round((b.to - b.from) / 1000);
  const title = [
    `${name.key} ${name.title ?? ""}`.trim(),
    [name.project, r.attempt, r.route && `route ${r.route}`, r.runner].filter(Boolean).join(" · "),
    `${o.word} · started ${r.started!.toUTCString().replace("GMT", "UTC")}`,
    ACTIVE_RUN.includes(r.state) ? `running for ${short(took)}` : `took ${short(r.durationS) ?? "—"}`,
  ].join("\n");
  return (
    <PeekLink
      kind="run"
      id={r.jobKey}
      className="absolute inset-y-0 flex items-center overflow-hidden rounded-[5px] border-l-[3px] px-1.5 text-[11.5px] font-medium whitespace-nowrap text-ink hover:brightness-95"
      style={{
        left: `${left}%`,
        width: `max(${width}%, 4px)`,
        borderColor: tone.fg,
        background: o.striped ? `repeating-linear-gradient(135deg, ${tone.bg} 0 5px, color-mix(in srgb, ${tone.fg} 22%, ${tone.bg}) 5px 7px)` : tone.bg,
      }}
      title={title}
      label={`${name.key} ${o.word}`}
    >
      {width > 5 && (
        <span className={width > 14 ? "inline-flex" : "hidden @[900px]:inline-flex"}>
          <span aria-hidden style={{ color: tone.fg }}>
            {o.glyph}
          </span>
          <span className="num ml-1">{name.key}</span>
        </span>
      )}
    </PeekLink>
  );
}
