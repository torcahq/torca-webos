"use client";

/**
 * The console of one run: one component on the run page, the ticket page and (its last 200 lines) the
 * side panel. A list of steps, not of lines: one fixed-height row per tool call, the agent's words between them, torca's
 * phase lines as headings (step model: src/live/console-parse.ts). Slots, top to bottom, the same everywhere ("—" when
 * unknown): header (Console · run · state · newest-line age) / four answers (doing now, tool errors, files edited, log
 * held) / toolbar (All · Agent · Errors · Changes with counts, search, Download) / steps (fixed height, scrolls inside) /
 * footer (Follow button, keys). Layout follows the console's own width (container query at 560 px).
 *
 * Every console opens at its end. A live one follows the end until the reader scrolls up, opens a row or presses the
 * Follow button. The list is one Tab stop: ↑ ↓ (j k) move by step, Enter or → ← open and close, E / Shift+E next and
 * previous tool error, / search, End follow again. The list is not a live region; a hidden status says what came, at most
 * twice a minute.
 *
 * Log text is untrusted: every string is a text node (never HTML or markdown, never a link), control and direction
 * characters are shown as visible codes, and each line is isolated so it cannot reorder what stands beside it.
 *
 *  - `ConsolePane`: draws from props (stories need no network).
 *  - `ConsoleView`: reads `/api/app/v1/runs/<key>/log` and feeds the pane. It reads only while the page is visible AND the
 *    console is on screen, so the Bridge stops sending within the watch's 30 s after the reader leaves.
 */
import { memo, useCallback, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";

import type { RunLogT } from "@/api-schema/v1";
import { StatusBadge, type StatusKind } from "@/ui/status";

import { HELD_LINES, MAX_LINES, TAIL_LINES } from "./console-limits";
import {
  buildSteps,
  byteSize,
  countAfter,
  countSteps,
  inputOf,
  isError,
  lastLine,
  openCalls,
  searchSteps,
  shortPath,
  shows,
  stripAnsi,
  toText,
  visible,
  type Call,
  type ConsoleLine,
  type Filter,
  type Step,
} from "./console-parse";
import s from "./console.module.css";

/* ---------- small helpers ---------- */

const nf = (n: number) => n.toLocaleString("en-GB");
const kib = (b: number) => (b < 1024 * 1024 ? `${(b / 1024).toFixed(b < 10240 ? 1 : 0)} KiB` : `${(b / 1048576).toFixed(1)} MiB`);
/** a duration in words; the data comes in 5 s chunks, so callers say "about" */
export const dur = (sec: number) => {
  const v = Math.max(0, Math.round(sec));
  return v < 90 ? `${v} s` : v < 5400 ? `${Math.round(v / 60)} min` : `${(v / 3600).toFixed(1)} h`;
};
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (ms: number, sec = false) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${sec ? `:${pad(d.getSeconds())}` : ""}`;
};
const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

/** The time, ticking once a second while `live` (a fixed `now` in stories). Only the few slots that count up use it. */
function useNow(live: boolean, fixed?: number): number {
  const [now, setNow] = useState(() => fixed ?? Date.now());
  useEffect(() => {
    if (fixed !== undefined || !live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live, fixed]);
  return fixed ?? now;
}

/* ---------- icons (decorative: the word is always there too) ---------- */

type IconKind = "ok" | "err" | "none" | "say" | "ph" | "warn" | "run";
const PATHS: Record<Exclude<IconKind, "run">, [string, number]> = {
  ok: ["M2.5 6.2 5 8.6l4.5-5", 1.8],
  err: ["m3 3 6 6M9 3 3 9", 1.8],
  none: ["M3 6h6", 1.8],
  say: ["M2 2.5h8v5.5H6L3.5 10V8H2z", 1.3],
  ph: ["M3 1.5v9M3 2.5h6L7.5 4.5 9 6.5H3", 1.3],
  warn: ["M6 1.5 11 10.5H1zM6 5v2.5M6 9v.2", 1.3],
};
function Icon({ kind }: { kind: IconKind }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
      {kind === "run" ? <circle cx="6" cy="6" r="3.2" fill="currentColor" /> : <path d={PATHS[kind][0]} fill="none" stroke="currentColor" strokeWidth={PATHS[kind][1]} strokeLinejoin="round" />}
    </svg>
  );
}

/* ---------- untrusted text ---------- */

/** One log string as text nodes: colour leftovers removed, control and direction characters shown as codes, hits marked. */
function Txt({ text, q, max }: { text: string; q?: string; max?: number }) {
  const pieces = visible(stripAnsi(text), max);
  return (
    <>
      {pieces.map((p, i) => {
        if ("ctl" in p)
          return (
            <span key={i} className={s.ctl} title="A control or text-direction character from the log, shown instead of obeyed">
              {p.ctl}
            </span>
          );
        if (!q) return p.text;
        const low = p.text.toLowerCase();
        const out: ReactNode[] = [];
        let from = 0;
        let j = low.indexOf(q);
        while (j >= 0 && q) {
          out.push(p.text.slice(from, j), <mark key={j} className={s.hit}>{p.text.slice(j, j + q.length)}</mark>);
          from = j + q.length;
          j = low.indexOf(q, from);
        }
        out.push(p.text.slice(from));
        return <span key={i}>{out}</span>;
      })}
    </>
  );
}

/* ---------- states ---------- */

export type PaneState = RunLogT["state"] | "error" | "loading";

export type ConsoleRunInfo = {
  /** "r2 of #126" */
  label: string;
  /** the run record says the run is over (its log may still be arriving) */
  ended?: boolean;
  /** how it ended: the badge and one sentence of the last row */
  outcome?: { word: string; kind?: StatusKind; text?: string } | null;
};

type Look = { word: string; kind: StatusKind };
function lookOf(state: PaneState, run: ConsoleRunInfo): Look {
  switch (state) {
    case "live":
      return { word: "live", kind: "good" };
    case "queued":
      return { word: "queued", kind: "waiting" };
    case "not_heard":
      return { word: "not live", kind: "person" };
    case "not_shared":
      return { word: "not shared", kind: "person" };
    case "error":
      return { word: "no answer", kind: "wrong" };
    case "loading":
      return { word: "loading", kind: "waiting" };
    case "ended":
      return run.outcome ? { word: run.outcome.word, kind: run.outcome.kind ?? "ended" } : { word: "run ended", kind: "ended" };
    case "waiting":
      return run.ended ? { word: "loading", kind: "waiting" } : { word: "waiting", kind: "waiting" };
  }
}

/* ---------- one step ---------- */

const FOLD_OVER = 40;
const FOLD_HEAD = 10;
const FOLD_TAIL = 20;

function LineBlock({ lines, cuts = [], q, cutNote }: { lines: string[]; cuts?: number[]; q: string; cutNote?: string | null }) {
  const [all, setAll] = useState(false);
  const mark = (k: string) => (
    <div key={k} className={s.cutmark}>
      <Icon kind="warn" /> Middle not kept{cutNote ? ` (${cutNote})` : ""}: only the first and last 4 KiB of an output are stored. What you look for may be in the gap.
    </div>
  );
  const put = (l: string, i: number) => [
    ...cuts.filter((c) => c === i).map((_, k) => mark(`c${i}-${k}`)),
    <div key={i}>{l ? <Txt text={l} q={q} /> : " "}</div>,
  ];
  const fold = lines.length > FOLD_OVER && !all;
  const head = fold ? lines.slice(0, FOLD_HEAD) : lines;
  const tailFrom = lines.length - FOLD_TAIL;
  return (
    <div className={s.txt}>
      {head.map((l, i) => put(l, i))}
      {fold && (
        <>
          <button type="button" className={s.showmore} onClick={() => setAll(true)}>
            Show the {nf(lines.length - FOLD_HEAD - FOLD_TAIL)} lines between{cuts.some((c) => c > FOLD_HEAD && c < tailFrom) ? " (text was also cut there)" : ""}
          </button>
          {lines.slice(tailFrom).map((l, i) => put(l, tailFrom + i))}
        </>
      )}
      {cuts.filter((c) => c >= lines.length).map((_, k) => mark(`e${k}`))}
    </div>
  );
}

function CallBody({ c, q, id }: { c: Call; q: string; id: string }) {
  const inp = inputOf(c);
  const j = inp.json;
  let input: ReactNode;
  if (c.bare) input = <div className={s.cutmark}>After the run&apos;s 2 MiB limit only the call is recorded. Its input and output were not kept.</div>;
  else if (c.orphan) input = <div className={s.blkH}>The call itself is in a part of the log that is not loaded.</div>;
  else if (j && c.name === "Edit" && typeof j.old_string === "string") {
    const rows = [...j.old_string.split("\n").map((l) => [s.del, `− ${l}`] as const), ...String(j.new_string ?? "").split("\n").map((l) => [s.add, `+ ${l}`] as const)];
    input = (
      <div>
        <div className={s.blkH}>
          Edit of <Txt text={shortPath(inp.file ?? "?")} max={300} /> · − removed, + added
        </div>
        <div className={s.txt}>
          {rows.map(([k, l], i) => (
            <div key={i} className={k}>
              <Txt text={l} q={q} />
            </div>
          ))}
        </div>
      </div>
    );
  } else if (j && c.name === "Write" && typeof j.content === "string") {
    input = (
      <div>
        <div className={s.blkH}>
          New content of <Txt text={shortPath(inp.file ?? "?")} max={300} />
        </div>
        <LineBlock lines={j.content.replace(/\n$/, "").split("\n")} q={q} />
      </div>
    );
  } else {
    const t = inp.command ?? (j ? JSON.stringify(j, null, 2) : c.input);
    input = (
      <div>
        <div className={s.blkH}>
          {inp.command !== null ? "Command" : "Input"}
          {c.inputCut ? " · cut at 8 KiB: only its start was kept" : ""}
        </div>
        {t ? <LineBlock lines={t.split("\n")} q={q} /> : <div className={s.blkH}>none</div>}
      </div>
    );
  }
  const r = c.res;
  const empty = r ? !r.lines.some((l) => l.trim()) : true;
  return (
    <div className={s.body} id={id}>
      {input}
      {r && !c.bare && (
        <div>
          <div className={s.blkH}>
            {r.error ? "Error output" : "Output"} · {empty ? "empty" : `${nf(r.lines.length)} ${r.lines.length === 1 ? "line" : "lines"}`}
          </div>
          {(!empty || r.cuts.length > 0) && <LineBlock lines={r.lines} cuts={r.cuts} q={q} cutNote={r.cutNote} />}
        </div>
      )}
    </div>
  );
}

function Time({ at, show }: { at: number | null; show: boolean }) {
  return (
    <span className={cx(s.tm, s.num)} title={at !== null ? `Reached the web app at ${clock(at, true)}, within a few seconds of when it happened` : undefined}>
      {show && at !== null ? clock(at) : ""}
    </span>
  );
}

/** "running · about 40 s": counts up once a second, alone (the list does not re-render for it). */
function Since({ at, live, fixedNow, prefix }: { at: number | null; live: boolean; fixedNow?: number; prefix: string }) {
  const now = useNow(live, fixedNow);
  return <>{at === null ? (prefix ? prefix.replace(/ · $/, "") : "time unknown") : `${prefix}about ${dur((now - at) / 1000)}`}</>;
}

type RowCtx = {
  q: string;
  live: boolean;
  /** the run is not over (a call without a result may still get one) */
  going: boolean;
  fixedNow?: number;
  domId: string;
  focusId: string;
  toggle: (id: number) => void;
  toggleFull: (id: number) => void;
};

const AgentRow = memo(function AgentRow({ st, q, cur, full, showTime, focusId, toggleFull }: { st: Extract<Step, { kind: "agent" }>; q: string; cur: boolean; full: boolean; showTime: boolean; focusId: string; toggleFull: (id: number) => void }) {
  const p = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  useLayoutEffect(() => {
    const el = p.current;
    if (el && !full) setOver(el.scrollHeight > el.clientHeight + 1);
  }, [full, st.lines.length]);
  const text = st.lines.join("\n").trim();
  const fid = String(st.id);
  return (
    <li className={cx(s.it, cur && s.cur)}>
      <div
        className={s.line}
        data-fid={fid}
        tabIndex={focusId === fid ? 0 : -1}
        onKeyDown={(e) => {
          if (e.key === "Enter" && e.target === e.currentTarget && (over || full)) {
            e.preventDefault();
            toggleFull(st.id);
          }
        }}
      >
        <span className={cx(s.ico, s.muted)}>
          <Icon kind="say" />
        </span>
        <div ref={p} className={cx(s.prose, s.wide, s.iso, !full && s.clamp)}>
          <span className={s.sr}>{st.sub !== null ? `Subagent ${st.sub}: ` : "Agent: "}</span>
          {st.sub !== null && <span className={s.muted} aria-hidden="true">subagent {st.sub} · </span>}
          {text ? <Txt text={text} q={q} /> : <i className={s.muted}>(text not kept)</i>}
          {st.cut && <span className={s.muted}> … the rest of this message (over 8 KiB) was not kept</span>}
        </div>
        <Time at={st.at} show={showTime} />
        <span />
        {(over || full) && (
          <button type="button" tabIndex={-1} className={s.more} onClick={() => toggleFull(st.id)} aria-expanded={full}>
            {full ? "Show less" : "Show all"}
          </button>
        )}
      </div>
    </li>
  );
});

const CallRow = memo(function CallRow({ c, ctx, open, cur, hit, showTime }: { c: Call; ctx: RowCtx; open: boolean; cur: boolean; hit: boolean; showTime: boolean }) {
  const { q, live } = ctx;
  const st: "ok" | "err" | "run" | "none" = c.bare ? (c.res?.error ? "err" : "none") : c.orphan ? (c.res?.error ? "err" : c.res ? "ok" : "none") : !c.res ? (live ? "run" : "none") : c.res.error ? "err" : "ok";
  const word = { ok: "ok", err: "error", run: "running", none: c.bare ? "not kept" : "no result" }[st];
  const inp = inputOf(c);
  const cutIn = Boolean(c.res && c.res.cuts.length);
  let res: ReactNode;
  if (c.bare) res = "text not kept";
  else if (!c.res) res = live ? <Since at={c.at} live={live} fixedNow={ctx.fixedNow} prefix="running · " /> : ctx.going ? "no result yet" : "no result: the run ended first";
  else if (c.res.error) {
    const last = lastLine(c.res.lines);
    res = (
      <>
        <b>error</b> · {last ? <Txt text={last} max={300} /> : "no text"}
        {cutIn ? " · middle cut" : ""}
      </>
    );
  } else res = `${c.res.lines.some((l) => l.trim()) ? `${nf(c.res.lines.length)} ${c.res.lines.length === 1 ? "line" : "lines"}` : "no output"}${cutIn ? " · middle cut" : ""}`;
  const titleHit = hit && `${c.name} ${inp.summary}`.toLowerCase().includes(q);
  const fid = String(c.id);
  const bodyId = `${ctx.domId}-b${c.id}`;
  return (
    <li className={cx(s.it, st === "err" && s.callErr, open && s.open, cur && s.cur)}>
      <button type="button" className={s.row} data-fid={fid} tabIndex={ctx.focusId === fid ? 0 : -1} aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => ctx.toggle(c.id)}>
        <span className={cx(s.ico, s[st === "run" ? "running" : st])}>
          <Icon kind={st} />
          <span className={s.sr}>{word}, step</span>
        </span>
        <span className={cx(s.n, s.num)}>{c.call}</span>
        <bdi className={s.tool}>{c.name ? <Txt text={c.name} max={80} /> : "?"}</bdi>
        <bdi className={s.sum}>{c.bare || c.orphan ? "—" : <Txt text={inp.summary} q={q} max={300} />}</bdi>
        <span className={s.res}>
          {hit && !titleHit && (
            <>
              <mark className={s.hit}>match inside</mark> ·{" "}
            </>
          )}
          {res}
        </span>
        <Time at={c.at} show={showTime} />
        <span className={s.chev} aria-hidden="true">
          ▶
        </span>
      </button>
      {open && <CallBody c={c} q={q} id={bodyId} />}
    </li>
  );
});

/* ---------- the pane ---------- */

export type EarlierProps = { count: number; onLoad: () => void; onLoadAll?: () => void; loading: boolean };

export type PaneProps = {
  state: PaneState;
  /** the lines held, ascending `n` */
  lines: ConsoleLine[];
  run: ConsoleRunInfo;
  /** lines of the run the copy holds (contiguous) */
  held?: number;
  /** the first held line is not loaded: say so and offer the rest */
  earlier?: EarlierProps | null;
  /** held lines not loaded (counts then say "at least"); defaults to `earlier.count` */
  unloaded?: number;
  /** when the Bridge was last heard (ms) */
  heardAt?: number | null;
  /** "full" (run and ticket pages) or "tail" (side panel: last 200 lines, no toolbar) */
  mode?: "full" | "tail";
  /** where the whole log is (the ticket's page with this run chosen), for "Open ↗" (tail) */
  openHref?: string;
  /** more in the header's right end (a "Full page" link) */
  actions?: ReactNode;
  title?: string;
  /** fixed height of the steps pane (CSS length); phone height apart */
  height?: string;
  phoneHeight?: string;
  onDownload?: () => void;
  downloading?: boolean;
  /** Download holds only part of the log ("Download so far") */
  partial?: boolean;
  /** an empty console's reason, overriding the state's */
  empty?: { title: string; text?: string };
  /** stories: a fixed clock, a starting filter, query or pause */
  now?: number;
  startPaused?: boolean;
  initialFilter?: Filter;
  initialQuery?: string;
  initialOpen?: number[];
};

const FILTERS: [Filter, string][] = [
  ["all", "All"],
  ["agent", "Agent"],
  ["errors", "Errors"],
  ["changes", "Changes"],
];

function emptyOf(state: PaneState, run: ConsoleRunInfo): { title: string; text: string } {
  switch (state) {
    case "loading":
      return { title: "Reading the console", text: "The end comes first." };
    case "waiting":
      return run.ended
        ? { title: "No console lines for this run", text: "The Bridge has sent none. The worker may not have written a console file (a full disk, say), or the run is older than 30 days and its log is no longer kept. The run's facts remain." }
        : { title: "Waiting for the first lines", text: "The Bridge sends them at its next call: up to 30 s." };
    case "queued":
      return { title: "Queued: live in a moment", text: "8 consoles of this Bridge are live already. Until one closes, this one updates every 30 s." };
    case "not_heard":
      return { title: "The Bridge is not heard", text: "Nothing here is live. Lines show when it calls again." };
    case "not_shared":
      return { title: "Logs are not shared by this Bridge", text: "Add \"logs\" to share in [cloud] on the Bridge. Run facts still show." };
    case "error":
      return { title: "The console could not be read", text: "Trying again." };
    case "ended":
      return { title: "This run has no console lines", text: "The worker wrote none, or the log is older than 30 days and no longer kept." };
    case "live":
      return { title: "No lines yet", text: "" };
  }
}

export function ConsolePane(p: PaneProps) {
  const { state, lines, run, held, earlier, mode = "full", onDownload } = p;
  const tail = mode === "tail";
  const live = state === "live";
  const going = !run.ended && state !== "ended";
  const steps = useMemo(() => buildSteps(lines), [lines]);
  const counts = useMemo(() => countSteps(steps), [steps]);
  const pending = useMemo(() => openCalls(steps), [steps]);
  const errs = useMemo(() => steps.filter(isError), [steps]);
  const now = useNow(going && state !== "not_shared", p.now);

  const [filter, setFilter] = useState<Filter>(p.initialFilter ?? "all");
  const [query, setQuery] = useState(p.initialQuery ?? "");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [hit, setHit] = useState(-1);
  const [open, setOpen] = useState<Set<number>>(() => new Set(p.initialOpen ?? []));
  const [full, setFull] = useState<Set<number>>(() => new Set());
  const [focusId, setFocusId] = useState<string>("");
  const [follow, setFollow] = useState(!p.startPaused);
  const followRef = useRef(!p.startPaused);
  // the id of the newest step the reader had when following stopped: "n new" counts the steps after it (by id, so
  // earlier lines loaded above are not "new")
  const lastId = steps.at(-1)?.id ?? -1;
  const [pausedAt, setPausedAt] = useState<number | null>(p.startPaused ? (steps.at(-4)?.id ?? -1) : null);
  const list = useRef<HTMLOListElement>(null);
  const auto = useRef(false);
  const domId = `console-${useId().replace(/[^\w-]/g, "")}`;
  const input = useRef<HTMLInputElement>(null);

  const matches = useMemo(() => searchSteps(steps, q, filter), [steps, q, filter]);
  const matchSet = useMemo(() => new Set(matches.map((m) => m.id)), [matches]);
  const cur = hit >= 0 ? matches[hit] : undefined;

  const setFollowing = useCallback(
    (on: boolean) => {
      followRef.current = on;
      setFollow(on);
      setPausedAt(on ? null : lastId);
    },
    [lastId],
  );

  // our own scrolling is not the reader's
  const ownScroll = (f: () => void) => {
    auto.current = true;
    f();
    requestAnimationFrame(() => requestAnimationFrame(() => (auto.current = false)));
  };
  const toEnd = useCallback(() => {
    const el = list.current;
    if (el) ownScroll(() => (el.scrollTop = el.scrollHeight));
  }, []);

  // every console opens at its end; a following one stays there as steps arrive
  useLayoutEffect(() => {
    if (followRef.current) toEnd();
  }, [steps, toEnd, filter]);
  useLayoutEffect(() => {
    toEnd();
  }, [toEnd]);

  // Only the reader pauses following: a scroll counts as theirs when it follows their wheel, touch, pointer or key.
  // (Layout changes and a resized window scroll the list too; those must not stop a console that follows.)
  const intent = useRef(0);
  const meant = () => {
    intent.current = Date.now();
  };
  useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // a following console stays at its end when rows grow (a clamp measured, a body opened) or the pane changes size
    const ro = new ResizeObserver(() => {
      if (followRef.current) toEnd();
    });
    ro.observe(el);
    for (const li of el.children) ro.observe(li);
    return () => ro.disconnect();
  });
  const onScroll = () => {
    if (auto.current || Date.now() - intent.current > 1500) return;
    const el = list.current;
    if (!el) return;
    const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
    if (atEnd !== followRef.current) setFollowing(atEnd);
  };

  const toggle = useCallback(
    (id: number) => {
      setFocusId(String(id));
      setOpen((o) => {
        const n = new Set(o);
        if (n.has(id)) n.delete(id);
        else {
          n.add(id);
          followRef.current = false;
          setFollow(false);
          setPausedAt((x) => x ?? lastId);
        }
        return n;
      });
    },
    [lastId],
  );
  const toggleFull = useCallback((id: number) => {
    setFull((o) => {
      const n = new Set(o);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    followRef.current = false;
    setFollow(false);
  }, []);

  /** Bring a step into view (opened when it is a call), pause following, and give it focus. */
  const reveal = useCallback(
    (st: Step, focus: boolean) => {
      followRef.current = false;
      setFollow(false);
      setPausedAt((x) => x ?? lastId);
      if (!shows(st, filter)) setFilter("all");
      if (st.kind === "call") setOpen((o) => new Set(o).add(st.id));
      setFocusId(String(st.id));
      requestAnimationFrame(() => {
        const el = list.current?.querySelector<HTMLElement>(`[data-fid="${st.id}"]`);
        const box = list.current;
        if (!el || !box) return;
        ownScroll(() => (box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 48));
        if (focus) el.focus({ preventScroll: true });
      });
    },
    [filter, lastId],
  );

  /** "n steps not shown by this filter · show all": back to All, at the first hidden step */
  const showHidden = (e: { currentTarget: HTMLElement }) => {
    const id = Number(e.currentTarget.dataset.show);
    const st = steps.find((x) => x.id === id);
    setFilter("all");
    if (st) reveal(st, true);
  };
  const jumpErr = (dir: 1 | -1) => {
    if (!errs.length) return;
    const at = Number(focusId);
    const next = Number.isNaN(at) || focusId === "" ? (dir > 0 ? errs[0] : errs.at(-1)!) : dir > 0 ? (errs.find((e) => e.id > at) ?? errs[0]) : ([...errs].reverse().find((e) => e.id < at) ?? errs.at(-1)!);
    reveal(next, true);
  };
  const stepHit = (dir: 1 | -1) => {
    if (!matches.length) return;
    const h = (hit + dir + matches.length) % matches.length;
    setHit(h);
    reveal(matches[h], false);
  };
  const followNow = () => {
    setFollowing(true);
    setFocusId("");
    toEnd();
  };

  // the hidden status: what came, at most twice a minute; never the list itself
  const [said, setSaid] = useState("");
  const unsaid = useRef({ steps: 0, errors: 0, last: 0, prevSteps: steps.length, prevErrs: errs.length });
  useEffect(() => {
    const u = unsaid.current;
    u.steps += Math.max(0, steps.length - u.prevSteps);
    u.errors += Math.max(0, errs.length - u.prevErrs);
    u.prevSteps = steps.length;
    u.prevErrs = errs.length;
    const t = Date.now();
    if (u.steps > 0 && t - u.last >= 30_000) {
      setSaid(`${u.steps} new ${u.steps === 1 ? "step" : "steps"}${u.errors ? `, ${u.errors} tool ${u.errors === 1 ? "error" : "errors"}` : ""}.`);
      u.steps = 0;
      u.errors = 0;
      u.last = t;
    }
  }, [steps.length, errs.length]);

  /* ----- the rows, in order, with "n steps not shown" in place of what a filter hides ----- */
  const rows: ReactNode[] = [];
  const fids: string[] = [];
  const ctx = useMemo<RowCtx>(() => ({ q, live, going, fixedNow: p.now, domId, focusId, toggle, toggleFull }), [q, live, going, p.now, domId, focusId, toggle, toggleFull]);
  if (earlier && earlier.count > 0) {
    rows.push(
      <li key="earlier" className={cx(s.it, s.limit)}>
        <div className={s.line}>
          <span className={s.ico}>
            <Icon kind="none" />
          </span>
          <span className={s.wide}>
            Lines 1–{nf(earlier.count)} are stored but not loaded here. Counts above cover the loaded part only.
          </span>
          <span />
          <span />
        </div>
      </li>,
      <li key="earlier-btn" className={s.it}>
        <div className={s.line}>
          <span />
          <span className={cx(s.wide, s.loadRow)}>
            <button type="button" className={s.btn} disabled={earlier.loading} onClick={earlier.onLoad}>
              {earlier.loading ? "Loading…" : `Load ${nf(Math.min(MAX_LINES, earlier.count))} earlier lines`}
            </button>
            {earlier.onLoadAll && earlier.count > MAX_LINES && (
              <button type="button" className={s.btn} disabled={earlier.loading} onClick={earlier.onLoadAll}>
                Load all · {nf(earlier.count)} lines
              </button>
            )}
          </span>
          <span />
          <span />
        </div>
      </li>,
    );
  }
  let hidden: Step[] = [];
  let prevAt: number | null = null;
  const minuteChanged = (at: number | null) => {
    const show = at !== null && (prevAt === null || Math.floor(prevAt / 60000) !== Math.floor(at / 60000));
    if (at !== null) prevAt = at;
    return show;
  };
  const flush = () => {
    if (!hidden.length) return;
    const first = hidden[0];
    const n = hidden.length;
    hidden = [];
    const fid = `g${first.id}`;
    fids.push(fid);
    rows.push(
      <li key={fid} className={cx(s.it, s.gap)}>
        <button
          type="button"
          className={s.row}
          data-fid={fid}
          tabIndex={-1}
          data-show={first.id}
          onClick={showHidden}
        >
          <span className={s.ico} aria-hidden="true">
            ⋯
          </span>
          <span className={s.wide}>
            {nf(n)} {n === 1 ? "step" : "steps"} not shown by this filter · show all
          </span>
        </button>
      </li>,
    );
  };
  for (const st of steps) {
    if (!shows(st, filter)) {
      hidden.push(st);
      continue;
    }
    flush();
    const isCur = cur?.id === st.id;
    const fid = String(st.id);
    fids.push(fid);
    const showTime = minuteChanged(st.at);
    if (st.kind === "call") rows.push(<CallRow key={fid} c={st} ctx={ctx} open={open.has(st.id)} cur={isCur} hit={matchSet.has(st.id)} showTime={showTime} />);
    else if (st.kind === "agent") rows.push(<AgentRow key={fid} st={st} q={q} cur={isCur} full={full.has(st.id) || isCur} showTime={showTime} focusId={focusId} toggleFull={toggleFull} />);
    else if (st.kind === "phase")
      rows.push(
        <li key={fid} className={cx(s.it, s.phase, isCur && s.cur)}>
          <div className={s.line} data-fid={fid} tabIndex={focusId === fid ? 0 : -1}>
            <span className={cx(s.ico, s.muted)}>
              <Icon kind="ph" />
            </span>
            <h4 className={s.wide}>
              <span className={s.sr}>torca: </span>
              <bdi>
                <Txt text={st.text} q={q} />
              </bdi>
            </h4>
            <Time at={st.at} show={showTime} />
            <span />
          </div>
        </li>,
      );
    else if (st.kind === "limit")
      rows.push(
        <li key={fid} className={cx(s.it, s.limit)}>
          <div className={s.line} data-fid={fid} tabIndex={focusId === fid ? 0 : -1}>
            <span className={s.ico}>
              <Icon kind="warn" />
            </span>
            <span className={s.wide}>The run&apos;s 2 MiB limit was reached here. Later steps show the call only; their text was not kept anywhere.</span>
            <Time at={st.at} show={showTime} />
            <span />
          </div>
        </li>,
      );
    else if (st.kind === "cut")
      rows.push(
        <li key={fid} className={cx(s.it, s.limit)}>
          <div className={s.line} data-fid={fid} tabIndex={focusId === fid ? 0 : -1}>
            <span className={s.ico}>
              <Icon kind="warn" />
            </span>
            <span className={cx(s.wide, s.iso)}>Text not kept here{st.text ? <>: <Txt text={st.text} max={300} /></> : "."}</span>
            <Time at={st.at} show={showTime} />
            <span />
          </div>
        </li>,
      );
    else
      rows.push(
        <li key={fid} className={cx(s.it, s.gap)}>
          <div className={cx(s.line, s.muted)} data-fid={fid} tabIndex={focusId === fid ? 0 : -1}>
            <span className={s.ico} aria-hidden="true">
              ⋯
            </span>
            <span className={s.wide}>
              Lines {nf(st.from + 1)}–{nf(st.to)} are not in the copy.
            </span>
            <span />
            <span />
          </div>
        </li>,
      );
  }
  flush();
  if (q && !matches.length && steps.length)
    rows.push(
      <li key="nomatch" className={s.it}>
        <div className={s.line}>
          <span />
          <span className={s.wide}>
            No step matches “<Txt text={query.trim()} max={100} />” in the {nf(lines.length)} lines loaded{filter === "all" ? "." : " with this filter."}{" "}
            <button
              type="button"
              className={s.more}
              style={{ display: "inline" }}
              onClick={() => {
                setQuery("");
                setFilter("all");
                setHit(-1);
              }}
            >
              Clear search
            </button>
          </span>
          <span />
          <span />
        </div>
      </li>,
    );

  // the last row is always there: what the reader waits for, or how it ended
  const noAgent = steps.length > 0 && !steps.some((x) => x.kind === "call" || x.kind === "agent");
  const lastPending = pending.at(-1);
  let endText: ReactNode;
  const endLook = lookOf("ended", run);
  if (state === "ended")
    endText = (
      <>
        <StatusBadge word={endLook.word} kind={endLook.kind} />
        <span>{noAgent ? "The run ended before the agent started, so there are no steps." : (run.outcome?.text ?? "The run ended.")}</span>
      </>
    );
  else if (run.ended)
    endText = (
      <>
        <StatusBadge word={endLook.word} kind={endLook.kind} />
        <span>The run ended; its stored log is still arriving ({nf(lines.length)} lines so far). The end comes first.</span>
      </>
    );
  else if (state === "not_heard" || state === "error" || state === "queued") {
    const lastAt = [...lines].reverse().find((l) => l.at != null)?.at ?? null;
    endText = (
      <span>
        {lastAt !== null ? `Lines up to ${clock(lastAt)}. ` : ""}
        {state === "queued" ? "Updates every 30 s until a live console of this Bridge closes." : "The run may still be going; nothing here is live."}
      </span>
    );
  } else if (lastPending)
    endText = (
      <span>
        Waiting for the result of #{lastPending.call} <Txt text={lastPending.name} max={80} /> · <Since at={lastPending.at} live={live} fixedNow={p.now} prefix="" />
        {pending.length > 1 ? ` · and ${pending.length - 1} more` : ""}
      </span>
    );
  else endText = <span>Waiting for the agent&apos;s next step (thinking is not logged).</span>;
  if (steps.length) {
    fids.push("end");
    rows.push(
      <li key="end" className={cx(s.it, s.endrow)}>
        <div className={s.line} data-fid="end" tabIndex={focusId === "end" ? 0 : -1}>
          <span className={cx(s.ico, live && s.running)}>{live && <Icon kind="run" />}</span>
          <span className={s.wide}>{endText}</span>
          <span />
          <span />
        </div>
      </li>,
    );
  }
  // one Tab stop: the focused step, else the last
  const tabFid = fids.includes(focusId) ? focusId : fids.at(-1);

  const onKey = (e: KeyboardEvent<HTMLOListElement>) => {
    if ((e.target as HTMLElement).closest("input, textarea") || e.altKey || e.ctrlKey || e.metaKey) return;
    const els = [...(list.current?.querySelectorAll<HTMLElement>("[data-fid]") ?? [])];
    const i = els.findIndex((x) => x.dataset.fid === (fids.includes(focusId) ? focusId : tabFid));
    const go = (j: number) => {
      const el = els[Math.max(0, Math.min(els.length - 1, j))];
      if (!el) return;
      e.preventDefault();
      if (el !== els.at(-1) && followRef.current) {
        followRef.current = false;
        setFollow(false);
        setPausedAt(steps.length);
      }
      setFocusId(el.dataset.fid ?? "");
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "nearest" });
    };
    const k = e.key;
    if (k === "ArrowDown" || k === "j") go(i + 1);
    else if (k === "ArrowUp" || k === "k") go(i - 1);
    else if (k === "Home") go(0);
    else if (k === "End") {
      go(els.length - 1);
      followNow();
    } else if (k === "e" || k === "E") {
      e.preventDefault();
      jumpErr(e.shiftKey ? -1 : 1);
    } else if ((k === "ArrowRight" || k === "ArrowLeft") && els[i]?.hasAttribute("aria-expanded")) {
      const isOpen = els[i].getAttribute("aria-expanded") === "true";
      if (isOpen !== (k === "ArrowRight")) {
        e.preventDefault();
        const more = els[i].querySelector<HTMLElement>("button");
        (els[i].tagName === "BUTTON" ? els[i] : (more ?? els[i])).click();
      }
    }
  };
  // apply the roving tab stop after each render (rows render their own tabIndex from focusId; the fallback is the last)
  useLayoutEffect(() => {
    if (fids.includes(focusId)) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-fid="${tabFid}"]`);
    if (el) el.tabIndex = 0;
  });

  /* ----- header and answers ----- */
  const look = lookOf(state, run);
  const newestAt = [...lines].reverse().find((l) => l.at != null)?.at ?? null;
  const heardS = p.heardAt != null ? (now - p.heardAt) / 1000 : null;
  let age: string;
  if (state === "live" || (state === "waiting" && going && lines.length)) {
    if (newestAt === null) age = "—";
    else {
      const quiet = (now - newestAt) / 1000;
      age = quiet >= 60 ? `quiet for ${dur(quiet)}${heardS !== null ? ` · Bridge heard ${dur(heardS)} ago` : ""}` : `newest line ${dur(quiet)} ago`;
    }
  } else if (state === "queued") age = "updates every 30 s";
  else if (state === "not_heard") age = heardS !== null ? `Bridge not heard for ${dur(heardS)}` : "Bridge not heard";
  else if (state === "waiting") age = run.ended ? "stored log arriving" : "waiting for the Bridge";
  else if (state === "error") age = "trying again";
  else if (state === "ended") age = newestAt !== null ? `ended ${clock(newestAt)} · ${earlier?.count ? "part of the log loaded" : "whole log held"}` : earlier?.count ? "part of the log loaded" : "whole log held";
  else age = "";

  const partialCounts = (p.unloaded ?? earlier?.count ?? 0) > 0;
  const some = partialCounts ? "at least " : "";
  const empty = !lines.length;
  const doing = (() => {
    const last = lastPending ?? [...steps].reverse().find((x): x is Call => x.kind === "call" && !x.orphan);
    if (!last) return <span>—</span>;
    if (last.bare) return <span>#{last.call} <Txt text={last.name} max={80} /> · its text was not kept</span>;
    const sum = (c: Call) => (
      <code className={s.iso}>
        <Txt text={inputOf(c).summary} max={200} />
      </code>
    );
    if (live && pending.length)
      return (
        <span>
          #{last.call} <Txt text={last.name} max={80} /> {sum(last)} · <Since at={last.at} live={live} fixedNow={p.now} prefix="" />
          {pending.length > 1 ? ` · and ${pending.length - 1} more` : ""}
        </span>
      );
    if (live) return <span>Thinking or writing since #{last.call} <Txt text={last.name} max={80} /> (thinking is not logged)</span>;
    return (
      <span>
        #{last.call} <Txt text={last.name || "?"} max={80} /> {sum(last)}
      </span>
    );
  })();
  const bytes = useMemo(() => byteSize(lines), [lines]);
  const heldText = empty ? "—" : partialCounts && held ? `last ${nf(lines.length)} of ${nf(held)} lines` : `${nf(lines.length)} lines · ${kib(bytes)} of 2 MiB`;
  const countOf: Record<Filter, number> = { all: counts.all, agent: counts.agent, errors: counts.errors, changes: counts.changes };
  const style = { ...(p.height ? { "--console-h": p.height } : {}), ...(p.phoneHeight ? { "--console-h-phone": p.phoneHeight } : {}) } as CSSProperties;
  const nothing = emptyOf(state, run);
  const fresh = !follow && pausedAt !== null ? countAfter(steps, pausedAt) : 0;

  return (
    <section
      className={s.console}
      style={style}
      aria-label={`Console of ${run.label}`}
      onKeyDown={(e) => {
        if (e.key === "/" && !tail && !(e.target as HTMLElement).closest("input, textarea")) {
          e.preventDefault();
          input.current?.focus();
        }
      }}
    >
      <div className={s.head}>
        <h3>{p.title ?? "Console"}</h3>
        <span className={cx(s.run, s.num)}>{run.label}</span>
        <div className={s.state}>
          <StatusBadge word={look.word} kind={look.kind} />
          <span className={cx(s.age, s.num)} title={age}>
            {age}
          </span>
          {(p.actions || (tail && p.openHref)) && (
            <span className={s.headActions}>
              {p.actions}
              {tail && p.openHref && (
                <a className={s.link} href={p.openHref}>
                  Open ↗
                </a>
              )}
            </span>
          )}
        </div>
      </div>

      <dl className={cx(s.strip, s.num)}>
        <div>
          <dt>{going ? "Doing now" : "Last step"}</dt>
          <dd>{doing}</dd>
        </div>
        <div title="A tool error is not always the cause: agents often recover from one">
          <dt>Tool errors</dt>
          <dd>
            <span>{empty ? "—" : counts.errors ? `${some}${counts.errors}` : partialCounts ? "none in this part" : "none"}</span>
            <button type="button" className={cx(s.mini, s.errPrev)} aria-label="Previous tool error" disabled={!counts.errors} onClick={() => jumpErr(-1)}>
              ↑
            </button>
            <button type="button" className={s.mini} aria-label="Next tool error" disabled={!counts.errors} onClick={() => jumpErr(1)}>
              ↓
            </button>
          </dd>
        </div>
        <div title="Shell commands can change files too (sed -i, a formatter). The run's diff is the full truth">
          <dt>Files edited</dt>
          <dd>
            <span>
              {empty
                ? "—"
                : counts.changes
                  ? `${some}${counts.files ? `${counts.files} ${counts.files === 1 ? "file" : "files"} · ` : ""}${counts.changes} ${counts.changes === 1 ? "edit" : "edits"}`
                  : partialCounts
                    ? "none in this part"
                    : "none"}
            </span>
          </dd>
        </div>
        <div>
          <dt>Log held</dt>
          <dd>
            <span>{heldText}</span>
          </dd>
        </div>
      </dl>

      {!tail && (
        <div className={s.bar}>
          <div className={s.filters} role="group" aria-label="Show">
            {FILTERS.map(([k, label]) => (
              <button
                key={k}
                type="button"
                aria-pressed={filter === k}
                onClick={() => {
                  setFilter(k);
                  setHit(-1);
                }}
              >
                {label}
                <span className={cx(s.count, s.num)}>{partialCounts && countOf[k] ? `${countOf[k]}+` : countOf[k]}</span>
              </button>
            ))}
          </div>
          <div className={s.find}>
            <input
              ref={input}
              type="search"
              value={query}
              placeholder="Search this log"
              aria-label="Search this log, folded output included"
              onChange={(e) => {
                setQuery(e.target.value);
                setHit(-1);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  stepHit(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  setQuery("");
                  setHit(-1);
                }
              }}
            />
            <span className={cx(s.hits, s.num)} aria-live="polite">
              {q ? (matches.length ? `${hit >= 0 ? `${hit + 1} of ` : ""}${nf(matches.length)} ${matches.length === 1 ? "step" : "steps"}` : "no match") : ""}
            </span>
            <button type="button" className={s.mini} aria-label="Previous match" disabled={!matches.length} onClick={() => stepHit(-1)}>
              ↑
            </button>
            <button type="button" className={s.mini} aria-label="Next match" disabled={!matches.length} onClick={() => stepHit(1)}>
              ↓
            </button>
          </div>
          <button type="button" className={s.btn} disabled={!onDownload || p.downloading || empty} onClick={onDownload} title={p.partial ? "The lines held so far: the run is not over, or not every line is loaded" : "The whole console as text"}>
            {p.downloading ? "Preparing…" : p.partial ? "Download so far" : "Download"}
          </button>
        </div>
      )}

      <ol ref={list} className={s.log} aria-label="Steps of the run, oldest first" onScroll={onScroll} onKeyDown={(e) => {
          meant();
          onKey(e);
        }} onWheel={meant} onTouchMove={meant} onPointerDown={meant} onFocus={(e) => (e.target as HTMLElement).dataset.fid && setFocusId((e.target as HTMLElement).dataset.fid!)}>
        {empty ? (
          <li className={s.hole}>
            <b>{p.empty?.title ?? nothing.title}</b>
            {(p.empty?.text ?? nothing.text) && <span>{p.empty?.text ?? nothing.text}</span>}
          </li>
        ) : (
          rows
        )}
      </ol>

      <div className={s.foot}>
        {going && !empty ? (
          <button type="button" className={cx(s.btn, !follow && fresh > 0 && s.hasNew)} aria-pressed={follow} onClick={followNow}>
            {follow ? "Following the end" : fresh ? `Paused · ${nf(fresh)} new ↓` : "Paused · follow the end ↓"}
          </button>
        ) : (
          <button type="button" className={s.btn} disabled={empty} onClick={followNow}>
            Go to end ↓
          </button>
        )}
        {tail ? null : (
          <span className={s.keys}>
            <kbd>↑</kbd> <kbd>↓</kbd> step · <kbd>Enter</kbd> open · <kbd>E</kbd> next error · <kbd>/</kbd> search · <kbd>End</kbd> follow
          </span>
        )}
        <span className={s.sr} role="status">
          {said}
        </span>
      </div>
    </section>
  );
}

/* ---------- reading ---------- */

export type ConsoleSource = {
  jobKey: string;
  /** only a run of this ticket may be read (the ticket screen sets it) */
  ticket?: number | null;
  /** only this Bridge's run */
  bridge?: string | null;
};

const logUrl = (src: ConsoleSource, q: Record<string, string | number | undefined>) => {
  const u = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v !== undefined) u.set(k, String(v));
  if (src.ticket != null) u.set("ticket", String(src.ticket));
  if (src.bridge) u.set("bridge", src.bridge);
  const qs = u.toString();
  return `/api/app/v1/runs/${encodeURIComponent(src.jobKey)}/log${qs ? `?${qs}` : ""}`;
};

/** The answer's lines with the time their chunk reached the app (null when unknown). */
export function withTimes(d: Pick<RunLogT, "lines" | "marks">): ConsoleLine[] {
  const marks = d.marks ?? [];
  let m = -1;
  return d.lines.map((l) => {
    while (m + 1 < marks.length && marks[m + 1].n <= l.n) m++;
    const at = m >= 0 && marks[m].at ? Date.parse(marks[m].at!) : null;
    return { n: l.n, text: l.text, at };
  });
}

/** Lines of `add` that are not in `have` (by number), merged in order; beyond `cap` the oldest are dropped. */
export function merge(have: ConsoleLine[], add: ConsoleLine[], cap = HELD_LINES): ConsoleLine[] {
  if (add.length === 0) return have;
  const lastN = have.at(-1)?.n ?? -1;
  let out: ConsoleLine[];
  if (add[0].n > lastN) out = [...have, ...add];
  else {
    const seen = new Set(have.map((l) => l.n));
    out = [...have, ...add.filter((l) => !seen.has(l.n))].sort((a, b) => a.n - b.n);
  }
  return out.length > cap ? out.slice(-cap) : out;
}

const EVERY_MS = 3000;
const QUEUED_MS = 30_000;
const SLOW_MS = 15_000;

type Held = { state: PaneState; held: number; first: number; end: boolean; heardAt: number | null; lines: ConsoleLine[] };

/**
 * Reads the run's console and draws it. `tail`: the side panel's last 200 lines. A finished run's whole log loads in the
 * background (stored chunks, no Bridge call), in reads of 5,000 lines, so counts and search are complete; a live one
 * loads earlier lines on request. Not read while the page is hidden or the console is out of view.
 */
export function ConsoleView({
  source,
  run,
  mode = "full",
  height,
  phoneHeight,
  openHref,
  actions,
  title,
  fallback = [],
  fallbackNote,
}: {
  source: ConsoleSource;
  run: ConsoleRunInfo;
  mode?: "full" | "tail";
  height?: string;
  phoneHeight?: string;
  openHref?: string;
  actions?: ReactNode;
  title?: string;
  /** older copied lines, shown only until the Bridge has sent any */
  fallback?: ConsoleLine[];
  fallbackNote?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const tail = mode === "tail";
  const cap = tail ? TAIL_LINES : HELD_LINES;
  const [view, setView] = useState<Held>({ state: "loading", held: 0, first: 0, end: false, heardAt: null, lines: [] });
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const { jobKey, ticket, bridge } = source;
  const src = useMemo<ConsoleSource>(() => ({ jobKey, ticket, bridge }), [jobKey, ticket, bridge]);
  const linesRef = useRef<ConsoleLine[]>([]);
  // Reads started by the reader (Load earlier, Download) end with the component: a "Load all" of a long log must not go
  // on reading page after page once the console is closed or another run is chosen.
  const life = useRef<AbortController | null>(null);
  useEffect(() => {
    const c = new AbortController();
    life.current = c;
    return () => c.abort();
  }, []);
  const earlierBusy = useRef(false);

  useEffect(() => {
    // a different run is a different component (callers key it by job key), so nothing from another run is held here
    const ctrl = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let busy = false;
    let onScreen = false;
    let next: number | undefined;
    const seen = () => document.visibilityState === "visible" && onScreen;

    const poll = async (): Promise<number> => {
      try {
        const r = await fetch(logUrl(src, { after: next }), { signal: ctrl.signal, cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const d = (await r.json()) as RunLogT;
        linesRef.current = merge(linesRef.current, withTimes(d), cap);
        next = d.next;
        const finished = d.end && d.lines.length === 0;
        setView({ state: d.state, held: d.held, first: d.first ?? 0, end: d.end, heardAt: d.heard_at ? Date.parse(d.heard_at) : null, lines: linesRef.current });
        if (d.lines.length >= MAX_LINES && !tail) return 0; // a full answer: more may be waiting, read again at once
        if (d.state === "queued") return QUEUED_MS;
        return d.state === "not_shared" || finished ? SLOW_MS : EVERY_MS;
      } catch (e) {
        if ((e as Error).name === "AbortError") return EVERY_MS;
        setView((v) => ({ ...v, state: "error" }));
        return EVERY_MS;
      }
    };
    const go = () => {
      if (busy || !seen() || ctrl.signal.aborted) return;
      clearTimeout(timer);
      busy = true;
      void poll().then((wait) => {
        busy = false;
        if (!ctrl.signal.aborted) timer = setTimeout(go, wait);
      });
    };
    const io = new IntersectionObserver(
      (es) => {
        onScreen = es.some((e) => e.isIntersecting);
        if (onScreen) go();
      },
      { threshold: 0 },
    );
    if (root.current) io.observe(root.current);
    const vis = () => {
      if (document.visibilityState === "visible") go(); // one catch-up read on return
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      io.disconnect();
      document.removeEventListener("visibilitychange", vis);
    };
  }, [src, cap, tail]);

  const first = view.lines[0]?.n ?? 0;
  const notLoaded = Math.max(0, first - view.first);

  /** One read of the 5,000 lines before the first loaded one. */
  const readEarlier = useCallback(async (): Promise<boolean> => {
    const before = linesRef.current[0]?.n;
    const signal = life.current?.signal;
    if (before === undefined || before <= 0 || !signal || signal.aborted) return false;
    const r = await fetch(logUrl(src, { before }), { cache: "no-store", signal });
    if (!r.ok) return false;
    const d = (await r.json()) as RunLogT;
    if (signal.aborted) return false;
    const add = withTimes(d).filter((l) => l.n < before);
    if (!add.length) return false;
    linesRef.current = merge(linesRef.current, add, HELD_LINES);
    setView((v) => ({ ...v, lines: linesRef.current }));
    return linesRef.current.length < HELD_LINES;
  }, [src]);
  const loadEarlier = useCallback(
    async (all: boolean) => {
      // one at a time: the background load and a click (or two clicks) never read the same lines twice in parallel
      if (earlierBusy.current) return;
      earlierBusy.current = true;
      setLoadingEarlier(true);
      try {
        while ((await readEarlier()) && all);
      } catch {
        // aborted (closed) or the network failed: the buttons stay, nothing loops
      } finally {
        earlierBusy.current = false;
        if (!life.current?.signal.aborted) setLoadingEarlier(false);
      }
    },
    [readEarlier],
  );
  // finished: the whole log loads in the background, so counts and search are complete
  const ended = view.end;
  const background = useRef(false);
  useEffect(() => {
    if (tail || !ended || notLoaded <= 0 || view.held > HELD_LINES || background.current) return;
    // once per run: a failed read leaves the buttons, not a loop. Marked when it starts, not when it is planned: a
    // cleanup before the timer fires (a poll changed the counts, Strict Mode) must not cancel it for good.
    const t = setTimeout(() => {
      background.current = true;
      void loadEarlier(true);
    }, 0);
    return () => clearTimeout(t);
  }, [tail, ended, notLoaded, view.held, loadEarlier]);

  // Download: the whole console from line 0, read page by page; "so far" while the run is not over or a part is missing
  const download = useCallback(async () => {
    const signal = life.current?.signal;
    if (!signal || signal.aborted) return;
    setDownloading(true);
    try {
      let all: ConsoleLine[] = [];
      let after = 0;
      for (let page = 0; page < HELD_LINES / MAX_LINES; page++) {
        const r = await fetch(logUrl(src, { after }), { cache: "no-store", signal });
        if (!r.ok) break;
        const d = (await r.json()) as RunLogT;
        all = merge(all, withTimes(d));
        if (d.lines.length < MAX_LINES) break;
        after = d.next;
      }
      const whole = ended && all.length > 0 && all[0].n === 0 && all.every((l, i) => l.n === i);
      if (signal.aborted) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([toText(all)], { type: "text/plain;charset=utf-8" }));
      a.download = `console-${jobKey.replace(/[^\w.-]+/g, "_").slice(0, 80)}${whole ? "" : "-partial"}.log`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    } catch {
      // closed while reading: no file
    } finally {
      if (!signal.aborted) setDownloading(false);
    }
  }, [src, jobKey, ended]);

  const own = view.lines.length > 0;
  const shown = own ? view.lines : fallback;
  const partial = !(view.end && first === 0 && view.lines.every((l, i) => l.n === i));
  return (
    <div ref={root} className="min-w-0">
      <ConsolePane
        state={view.state}
        lines={shown}
        run={run}
        held={own ? view.held : undefined}
        heardAt={view.heardAt}
        unloaded={own ? notLoaded : 0}
        earlier={own && notLoaded > 0 && !tail ? { count: notLoaded, onLoad: () => void loadEarlier(false), onLoadAll: () => void loadEarlier(true), loading: loadingEarlier } : null}
        mode={mode}
        openHref={openHref}
        actions={actions}
        title={title}
        height={height}
        phoneHeight={phoneHeight}
        onDownload={own ? () => void download() : undefined}
        downloading={downloading}
        partial={partial}
        empty={!own && fallbackNote && !fallback.length ? { title: emptyOf(view.state, run).title, text: fallbackNote } : undefined}
      />
      {!own && fallback.length > 0 && fallbackNote && <p className="mt-2 text-[12px] text-ink-small">Older copy, not the Bridge&apos;s console: {fallbackNote}</p>}
    </div>
  );
}

