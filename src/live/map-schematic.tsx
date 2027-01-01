/**
 * The Live map's schematic: Bridge, hosts with their slots, GitHub. It decides what each box shows and where it sits by
 * default; ./map-canvas.tsx (client) lets the person move the boxes and draws the wires between them. Server-safe: no
 * database here (types only).
 *
 * Links (all open the side panel, none inside another): the Bridge box opens the Bridge; a host box opens the host
 * (its frame, name and status, not its slots); a busy slot opens THAT ticket (or the run, when it has none); GitHub is not a link.
 * It fills the page, but its boxes keep their size (a wide page spreads them) and the free slots are one line, as on Machines,
 * so a quiet fleet makes a small map.
 */
import type { ReactNode } from "react";

import type { PushRules } from "@/server/settings";
import { phaseTone } from "@/ui/phases";
import { toneOf } from "@/ui/status";

import type { RunRow, getHosts } from "./data";
import { ageS, hostWord, prNo, runName, setId, stageOf, toolsOf, word } from "./format";
import { WAITING_FOR_MACHINE } from "./row-map";
import { hostWhy, slotsHelp, slotsLine, slotsMaxOf } from "./host-load";
import { MapCanvas, type CanvasBox, type CanvasWire } from "./map-canvas";
import { PeekSvgLink } from "./peek";

export type HostRow = Awaited<ReturnType<typeof getHosts>>[number];

/** Seconds as a short duration: "40 s", "12 min", "3 h 5 min", "2 d 4 h". */
export function short(s: number | null | undefined) {
  if (s === null || s === undefined) return undefined;
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.round((s % 86400) / 3600)} h`;
}

const runnersOk = (h: HostRow) => h.runners.every((r) => r.authenticated !== false && r.available);
const runnerText = (r: HostRow["runners"][number]) => `${r.name} · ${r.authenticated === false ? "not logged in" : r.available ? "logged in" : "not installed"}`;

/** What a running run is doing, as a stage word for the lamp and the list. */
export const runStage = (r: RunRow) => stageOf(r.phase)?.stage ?? (r.host ? word(r.state) : WAITING_FOR_MACHINE);

export type MapData = {
  /** the workspace: the browser keeps the layout per workspace */
  workspace: string;
  bridgeName: string;
  /** the Bridge the copy came from, for its side panel; null before the first copy */
  bridgeId: string | null;
  /** the workspace's push rules (Settings → Workspace) */
  push: PushRules;
  copyAge: number | null;
  copyFailed: boolean;
  hosts: HostRow[];
  runsOn: (host: string) => RunRow[];
  noHost: RunRow[];
  counts: Record<string, number>;
  running: number;
  slots: number;
  /** live queues with their ready tickets */
  queues: { name: string; ready: number }[];
  forge: { open: { id: number; prUrl: string | null }[]; merged24h: number };
  project?: string;
  selected?: string;
  /** the ticket or the Bridge open in the side panel */
  pickedTicket?: number;
  pickedBridge?: boolean;
};

export const bridgeWord = (m: MapData) => (m.copyAge === null ? "waiting" : m.copyFailed || m.copyAge > m.push.staleS ? "offline" : "live");

/* Geometry of the schematic (SVG user units): the default places. Host boxes grow with their busy slots. */
const W = 1160;
const PER_ROW = 4;
const LAMP = { w: 100, h: 50, dx: 106, dy: 56 };
const HOST_X = 440;
const HOST_W = 20 * 2 + PER_ROW * LAMP.dx - (LAMP.dx - LAMP.w);
const HOST_GAP = 20;
/** the head of a host box: name, CPU and memory, status; the slots phrase; the runners line; the slots start below it */
const HOST_HEAD = 74;
/** the line of free slots under the busy ones */
const FREE_LINE = 28;
const lampRows = (busy: number) => Math.ceil(busy / PER_ROW) * LAMP.dy;
const hostH = (busy: number) => HOST_HEAD + lampRows(busy) + FREE_LINE;
/** queues with ready tickets that the Bridge box names; the rest is a count */
const QUEUES_MAX = 5;

/** The frame of a box. Inside a link it shows the keyboard focus with a heavier accent border. */
function Frame({ w, h, selected, dashed }: { w: number; h: number; selected?: boolean; dashed?: boolean }) {
  return (
    <rect
      width={w}
      height={h}
      rx="12"
      fill="var(--color-surface)"
      stroke={selected ? "var(--color-accent)" : "var(--color-line)"}
      strokeWidth={selected ? 2 : 1}
      strokeDasharray={dashed ? "5 4" : undefined}
      className="group-focus-visible:stroke-accent group-focus-visible:stroke-3"
    />
  );
}

const Dot = ({ x, y, word: w }: { x: number; y: number; word: string }) => <circle cx={x} cy={y} r="4.5" fill={toneOf(w).fg} />;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** On a host's link: connected or disconnected (the word in its colour), then how old the host's last report is. */
const linkLabel = (h: HostRow) =>
  h.stale ? (
    <>
      <tspan fill="var(--color-wrong)" fontWeight="600">✕ disconnected</tspan> · no report for {short(h.ageNowS) ?? "a while"}
    </>
  ) : (
    <>
      <tspan fill="var(--color-good)" fontWeight="600">● connected</tspan> · report {short(h.ageNowS) ?? "?"} old
    </>
  );

/** The share of a host's memory in use: as reported, else from what is free; null when it reports neither. */
const memPct = (l: HostRow["load"]) => l.mem_pct ?? (l.memory_free_gb !== null && l.memory_total_gb ? 100 * (1 - l.memory_free_gb / l.memory_total_gb) : null);

/** CPU or memory of a host in its last report, beside its name: label, bar, number. Without a value the bar stays empty and the number is a dash. */
function Load({ x, label, value }: { x: number; label: string; value: number | null }) {
  const v = value === null ? null : Math.min(100, Math.max(0, value));
  return (
    <g transform={`translate(${x} 0)`}>
      <text y="26" fontSize="11" fill="var(--color-ink-3)">
        {label}
      </text>
      <rect x="27" y="19" width="26" height="6" rx="3" fill="var(--color-rule)" />
      {v !== null && v > 0 && <rect x="27" y="19" width={Math.max(6, (26 * v) / 100)} height="6" rx="3" fill="var(--color-ink-3)" />}
      <text x="57" y="26" fontSize="11" fontWeight="600" fill="var(--color-ink-2)" className="num">
        {v === null ? "—" : `${Math.round(v)} %`}
      </text>
    </g>
  );
}

/** One busy slot of a host: the ticket (a link to it), its project and stage. Runs of other projects are dimmed. */
function Lamp({ x, y, run, now, dim, selected }: { x: number; y: number; run: RunRow; now: Date; dim: boolean; selected?: boolean }) {
  const t = phaseTone(runStage(run)) ?? { tint: toneOf("running").bg, text: toneOf("running").fg };
  const name = runName(run);
  const text = `${name.key} ${name.title ?? ""} · ${name.project ?? "no project"} · ${runStage(run)} · running for ${short(ageS(run.started, now)) ?? "—"}${dim ? " · other project" : ""}`;
  const body = (
    <>
      <rect
        width={LAMP.w}
        height={LAMP.h}
        rx="7"
        fill={t.tint}
        stroke={selected ? "var(--color-accent)" : "none"}
        strokeWidth={selected ? 2 : 1}
        className="group-focus-visible:stroke-accent group-focus-visible:stroke-3"
      />
          <text x="8" y="16" fontSize="12" fontWeight="600" fill="var(--color-ink)" className="num">
            {name.key}
          </text>
          <text x={LAMP.w - 8} y="16" fontSize="10.5" textAnchor="end" fill="var(--color-ink-3)" className="num">
            {short(ageS(run.started, now)) ?? ""}
          </text>
          <text x="8" y="30" fontSize="10.5" fill="var(--color-ink-2)">
            {clip(name.project ?? "—", 15)}
          </text>
          <text x="8" y="43" fontSize="10.5" fill={t.text}>
            {clip(runStage(run), 16)}
          </text>
    </>
  );
  return (
    <g transform={`translate(${x} ${y})`} opacity={dim ? 0.35 : 1}>
      <title>{text}</title>
      <PeekSvgLink {...(run.ticketId !== null ? { kind: "ticket", id: run.ticketId } : { kind: "run", id: run.jobKey })} label={text}>
        {body}
      </PeekSvgLink>
    </g>
  );
}

export function Schematic({ m, now }: { m: MapData; now: Date }) {
  const hosts: { h: HostRow; id: string; x: number; y: number; w: number; h_: number }[] = [];
  let y = 16;
  for (const h of m.hosts) {
    const hh = hostH(m.runsOn(h.name).length);
    hosts.push({ h, id: `host:${h.bridgeId}/${h.name}`, x: HOST_X, y, w: HOST_W, h_: hh });
    y += hh + HOST_GAP;
  }
  const named = m.queues.filter((r) => r.ready > 0);
  const queues = named.slice(0, QUEUES_MAX);
  const others = m.queues.length - queues.length;
  const queuesH = (queues.length + (others > 0 ? 1 : 0)) * 16;
  const bridge = { x: 16, y: 0, w: 290, h: 196 + queuesH };
  const H = Math.max(y - HOST_GAP + 16, bridge.h + 32);
  bridge.y = Math.round((H - bridge.h) / 2);
  const forge = { x: HOST_X + HOST_W + 70, y: 0, w: W - (HOST_X + HOST_W + 70) - 16, h: 124 };
  forge.y = Math.round((H - forge.h) / 2);
  const bw = bridgeWord(m);
  const publishing = m.hosts.flatMap((h) => m.runsOn(h.name)).filter((r) => r.phase === "publishing");
  const waiting = m.noHost.length;
  const inReview = m.counts.in_review ?? 0;

  const bridgeFace: ReactNode = (
    <>
      <Frame w={bridge.w} h={bridge.h} selected={m.pickedBridge} dashed={bw === "offline"} />
      <Dot x={20} y={24} word={bw} />
      <text x="32" y="28" fontSize="14" fontWeight="600" fill="var(--color-ink)">
        Bridge {clip(m.bridgeName, 18)}
      </text>
      <text x={bridge.w - 14} y="28" fontSize="11.5" textAnchor="end" fill={toneOf(bw).fg}>
        {bw}
      </text>
      <text x="20" y="50" fontSize="11.5" fill={bw === "offline" ? "var(--color-wrong)" : "var(--color-ink-2)"}>
        {m.copyAge === null ? "waiting for the first copy" : `copied ${short(m.copyAge)} ago${m.copyFailed ? " · CLI failed" : ` · ${m.push.every}`}`}
      </text>
      {(
        [
          ["ready", `${m.counts.ready ?? 0}`, waiting ? `${waiting} runs wait for a machine` : "tickets not started yet"],
          ["running", `${m.running}`, `of ${m.slots} slots`],
          ["in review", `${inReview}`, m.forge.open.length ? clip(m.forge.open.map((t) => `PR ${prNo(t.prUrl)}`).join(", "), 26) : "no open PR"],
          ["needs you", `${(m.counts.blocked ?? 0) + (m.counts.held ?? 0)}`, "blocked or held"],
        ] as const
      ).map(([k, n, note], i) => (
        <g key={k} transform={`translate(20 ${76 + i * 26})`}>
          <text fontSize="11.5" fill="var(--color-ink-3)">
            {k}
          </text>
          <text x="74" fontSize="13" fontWeight="600" fill="var(--color-ink)" className="num">
            {n}
          </text>
          <text x="104" fontSize="11.5" fill="var(--color-ink-2)">
            {note}
          </text>
        </g>
      ))}
      <line x1="20" x2={bridge.w - 20} y1="168" y2="168" stroke="var(--color-rule)" />
      <text x="20" y="186" fontSize="11" fill="var(--color-ink-3)">
        queues
      </text>
      {others > 0 && (
        <text x="20" y={204 + queues.length * 16} fontSize="11" fill="var(--color-ink-3)">
          {`${queues.length ? "and " : ""}${others} ${queues.length ? "more" : `with nothing ready`}`}
        </text>
      )}
      {queues.map((r, i) => (
        <g key={r.name} transform={`translate(20 ${204 + i * 16})`}>
          <text fontSize="11" fontFamily="var(--font-mono)" fill="var(--color-ink-2)">
            {clip(r.name, 24)}
          </text>
          <text x={bridge.w - 40} fontSize="11" textAnchor="end" fill="var(--color-ink-2)" className="num">
            {r.ready} ready
          </text>
        </g>
      ))}
    </>
  );

  const boxes: CanvasBox[] = [
    {
      id: "bridge",
      name: `Bridge ${m.bridgeName}`,
      ...bridge,
      side: 0,
      face: m.bridgeId ? (
        <PeekSvgLink kind="bridge" id={m.bridgeId} label={`Bridge ${m.bridgeName}: ${bw}, ${m.running} running of ${m.slots} slots`}>
          {bridgeFace}
        </PeekSvgLink>
      ) : (
        bridgeFace
      ),
    },
    ...hosts.map(({ h, id, x, y: by, w, h_ }): CanvasBox => {
      const runs = m.runsOn(h.name);
      const hw = hostWord(h);
      const free = Math.max(0, h.slotsLimit - runs.length);
      const slots = slotsLine(h.slotsUsed, h.slotsLimit, slotsMaxOf(h.load, h.settings));
      return {
        id,
        name: h.name,
        x,
        y: by,
        w,
        h: h_,
        side: 0.5,
        face: (
          <>
            {/* the host: its frame and head; the slots below are separate links */}
            <PeekSvgLink kind="host" id={setId(h.name)} label={`${h.name}: ${hw}, ${slots}${h.stale || h.load.cpu_pct === null ? "" : `, CPU ${Math.round(h.load.cpu_pct)} %`}${h.stale || memPct(h.load) === null ? "" : `, memory ${Math.round(memPct(h.load)!)} %`}`}>
              <g opacity={h.stale ? 0.7 : 1}>
                <Frame w={w} h={h_} selected={h.name === m.selected} dashed={h.stale} />
                <Dot x={20} y={22} word={h.stale ? "offline" : "online"} />
                <text x="32" y="26" fontSize="13.5" fontWeight="600" fill="var(--color-ink)">
                  {clip(h.name, 13)}
                </text>
                <text x={w - 14} y="26" fontSize="11.5" textAnchor="end">
                  <tspan fill={toneOf(h.stale ? "offline" : "online").fg} fontWeight="600">
                    {h.stale ? "offline" : "online"}
                  </tspan>
                  {!h.stale && <tspan fill={toneOf(hw).fg}> · {hw}</tspan>}
                </text>
                <text x="20" y="46" fontSize="11.5" fill="var(--color-ink-2)" className="num">
                  <title>{`${slots}. ${slotsHelp(h.settings?.slots_mode)}`}</title>
                  {slots}
                </text>
                <text x="20" y="64" fontSize="11" fill={runnersOk(h) ? "var(--color-ink-3)" : "var(--color-wrong)"}>
                  {clip([hostWhy(h) ?? "takes work", ...(toolsOf(h)?.ok === false ? ["tools missing"] : []), ...h.runners.map(runnerText)].join(" · "), 64)}
                </text>
                <Load x={142} label="CPU" value={h.stale ? null : h.load.cpu_pct} />
                <Load x={236} label="RAM" value={h.stale ? null : memPct(h.load)} />
              </g>
            </PeekSvgLink>
            <g opacity={h.stale ? 0.7 : 1}>
              {runs.map((r, s) => (
                <Lamp
                  key={r.jobKey}
                  x={20 + (s % PER_ROW) * LAMP.dx}
                  y={HOST_HEAD + Math.floor(s / PER_ROW) * LAMP.dy}
                  run={r}
                  selected={r.ticketId !== null && r.ticketId === m.pickedTicket}
                  now={now}
                  dim={!!m.project && runName(r).project !== m.project}
                />
              ))}
              <text x="20" y={HOST_HEAD + lampRows(runs.length) + 12} fontSize="11.5" fill="var(--color-ink-2)" className="num">
                {free === 0 ? "No free slot" : `${free} free slot${free === 1 ? "" : "s"}`}
              </text>
            </g>
          </>
        ),
      };
    }),
    {
      id: "github",
      name: "GitHub",
      ...forge,
      side: 1,
      face: (
        <>
          <Frame w={forge.w} h={forge.h} />
          <text x="14" y="26" fontSize="13.5" fontWeight="600" fill="var(--color-ink)">
            GitHub
          </text>
          <text x="14" y="46" fontSize="11.5" fill="var(--color-ink-2)">
            hosts push, open PRs
          </text>
          <text x="14" y="70" fontSize="11.5" fill="var(--color-ink-2)">
            {publishing.length ? clip(`now: ${publishing.map((r) => runName(r).key).join(", ")} publishing`, 22) : "now: nothing publishing"}
          </text>
          <text x="14" y="88" fontSize="11.5" fill="var(--color-ink-2)">
            {m.forge.open.length ? clip(`open: ${m.forge.open.map((t) => `PR ${prNo(t.prUrl)}`).join(", ")}`, 22) : "open: no PR"}
          </text>
          <text x="14" y="106" fontSize="11" fill="var(--color-ink-3)" className="num">
            {m.forge.merged24h} merged in 24 h
          </text>
        </>
      ),
    },
  ];

  // Hosts poll the Bridge; hosts push to GitHub. The wires start and end at heights inside their boxes.
  const n = hosts.length;
  const wires: CanvasWire[] = hosts.flatMap(({ h, id }, i): CanvasWire[] => {
    const hw = hostWord(h);
    const busy = m.runsOn(h.name).length > 0;
    const pub = publishing.some((r) => r.host === h.name);
    const lane = (i - (n - 1) / 2) * 14;
    return [
      {
        key: `${id}>bridge`,
        from: { box: id, dy: 32 },
        to: { box: "bridge", dy: 70 + (n === 1 ? (bridge.h - 100) / 2 : (i * (bridge.h - 100)) / (n - 1)) },
        lane,
        flow: h.stale ? undefined : busy ? "fast" : "slow",
        dots: busy ? "var(--color-working)" : "var(--color-good)",
        dashed: h.stale || hw === "paused" || hw === "no new work",
        tone: h.stale || hw === "not logged in" ? toneOf(hw).fg : busy ? "var(--color-working)" : "var(--color-slate-b)",
        label: linkLabel(h),
      },
      {
        key: `${id}>github`,
        from: { box: id, dy: 32 },
        to: { box: "github", dy: 62 },
        lane,
        flow: pub ? "fast" : undefined,
        tone: pub ? "var(--color-working)" : "var(--color-slate-c)",
      },
    ];
  });

  return <MapCanvas workspace={m.workspace} width={W} height={H} boxes={boxes} wires={wires} />;
}
