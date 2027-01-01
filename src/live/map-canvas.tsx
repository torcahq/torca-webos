"use client";

/**
 * The drawing of the Live map: boxes the person can move, and the wires between them that follow.
 *
 * - A box is dragged with mouse or touch (pointer events). Under a few pixels of travel a press is still a click, and a
 *   drag never counts as one: the click that ends it is swallowed.
 * - Keyboard: every link in a box stays a link (Tab, Enter). Shift + arrow keys move the focused box 12 units, so a drag
 *   is not the only way to move one. "Reset layout" is a button.
 * - Positions are offsets from the default place, kept per browser in localStorage under the workspace's key
 *   (./map-layout.ts). The server and the first client render draw the default places; the stored ones are applied
 *   after hydration (useSyncExternalStore with a server snapshot of "nothing stored").
 * The box contents (`face`) are drawn on the server in the box's own coordinates; this file only places them.
 */
import { useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";

import { clampOffset, isDrag, spread, layoutKey, NUDGE, parseLayout, wireEnds, withOffset, ZERO, type Anchor, type Offset, type Placed } from "./map-layout";

export type CanvasBox = Placed & {
  /** where it stands on a page wider than the map: at the left (0), in the middle (0.5) or at the right (1) */
  side: number;
  /** what the box is called, for the keyboard hint */
  name: string;
  /** the box drawn at (0, 0): its frame, text and links */
  face: ReactNode;
};

export type WireStyle = { lane?: number; flow?: "slow" | "fast"; dots?: string; dashed?: boolean; tone?: string; label?: ReactNode };
/** A call from `from` to `to` (the arrow points at `to`), each at a height inside its box. */
export type CanvasWire = WireStyle & { key: string; from: Anchor; to: Anchor };

/**
 * A link from the caller (x1, y1) to the callee (x2, y2), drawn as a route: level out of the caller, a vertical run,
 * level into the callee, with rounded 90° corners. `lane` shifts the vertical run sideways so links from several
 * hosts never share one. The arrowhead is drawn in the link's own colour at the callee's edge; the label sits on the
 * caller's level run, on the side the route does not turn to. `flow` moves dots along it in the call's direction:
 * "slow" while the caller is connected and polling, "fast" while work goes over the link.
 */
function Wire({ x1, y1, x2, y2, lane = 0, flow, dots, dashed, tone = "var(--color-slate-b)", label }: WireStyle & { x1: number; y1: number; x2: number; y2: number }) {
  const dir = x2 >= x1 ? 1 : -1;
  const HEAD = 9; // arrowhead length
  const GAP = 3; // between the arrow tip and the box border
  const tip = x2 - dir * GAP;
  const end = tip - dir * HEAD; // the line stops at the arrowhead's base
  const turn = (x1 + end) / 2 + lane;
  const dy = y2 - y1;
  const sy = dy >= 0 ? 1 : -1;
  const r = Math.max(0, Math.min(12, Math.abs(dy) / 2, Math.abs(turn - x1) - 2, Math.abs(end - turn) - 2));
  const d =
    Math.abs(dy) < 1
      ? `M${x1} ${y1} H${end}`
      : `M${x1} ${y1} H${turn - dir * r} Q${turn} ${y1} ${turn} ${y1 + sy * r} V${y2 - sy * r} Q${turn} ${y2} ${turn + dir * r} ${y2} H${end}`;
  return (
    <g>
      <path d={d} fill="none" stroke={tone} strokeOpacity={flow === "fast" ? 0.45 : 0.9} strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" strokeDasharray={dashed ? "6 5" : undefined} />
      {flow && <path d={d} fill="none" stroke={dots ?? tone} strokeWidth={flow === "fast" ? 3 : 2.5} strokeLinecap="round" className={flow === "fast" ? "flow" : "flow-slow"} />}
      <path d={`M${tip} ${y2} L${end} ${y2 - 5} Q${end + dir * 2} ${y2} ${end} ${y2 + 5} Z`} fill={tone} stroke={tone} strokeWidth="1" strokeLinejoin="round" />
      {label && (
        <text
          x={x1 + dir * 6}
          y={sy < 0 && Math.abs(dy) >= 1 ? y1 + 16 : y1 - 8}
          fontSize="11"
          fill="var(--color-ink-2)"
          textAnchor={dir < 0 ? "end" : "start"}
          paintOrder="stroke"
          stroke="var(--color-canvas)"
          strokeWidth="4"
          strokeLinejoin="round"
        >
          {label}
        </text>
      )}
    </g>
  );
}

/* ---------- the browser's own store: one JSON value per workspace ---------- */

const listeners = new Set<() => void>();
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  const other = () => {
    memory.clear(); // another tab moved a box: read it from storage again
    cb();
  };
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", other);
  };
};
const readStore = (key: string) => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // storage blocked: boxes still move, they are just not remembered
  }
};
function writeStore(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    /* blocked or full: the layout lasts until the page is left */
  }
  memory.set(key, value);
  listeners.forEach((l) => l());
}
/** What this page wrote, for when localStorage is blocked. */
const memory = new Map<string, string | null>();

export function MapCanvas({ workspace, width: least, height, boxes: given, wires }: { workspace: string; width: number; height: number; boxes: CanvasBox[]; wires: CanvasWire[] }) {
  const key = layoutKey(workspace);
  // The map fills the page, but its boxes keep their size: a wider page gives more room between them. A page narrower
  // than `least` scales the whole map down.
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const read = () => setRoom(Math.floor(el.clientWidth));
    read();
    const o = new ResizeObserver(read);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const width = Math.max(least, room ?? 0);
  const boxes = useMemo(() => spread(given, width - least), [given, width, least]);
  const gridId = useId();
  const svg = useRef<SVGSVGElement>(null);
  // null on the server and in the first client render: the default places
  const stored = useSyncExternalStore(
    subscribe,
    () => (memory.has(key) ? (memory.get(key) ?? null) : readStore(key)),
    () => null,
  );
  const canvas = useMemo(() => ({ w: width, h: height }), [width, height]);
  const layout = useMemo(() => parseLayout(stored, boxes, canvas), [stored, boxes, canvas]);
  const [drag, setDrag] = useState<{ id: string; o: Offset } | null>(null);

  const press = useRef<{ id: string; pointer: number; x: number; y: number; base: Offset; active: boolean; last: Offset } | null>(null);
  const swallow = useRef(false);

  const offsetOf = (id: string) => (drag?.id === id ? drag.o : (layout[id] ?? ZERO));
  const placed = new Map(boxes.map((b) => [b.id, { ...b, x: b.x + offsetOf(b.id).dx, y: b.y + offsetOf(b.id).dy }]));
  const moved = Object.keys(layout).length > 0;

  const commit = (id: string, o: Offset) => writeStore(key, withOffset(layout, id, o));

  const onDown = (b: CanvasBox) => (e: PointerEvent<SVGGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    swallow.current = false;
    press.current = { id: b.id, pointer: e.pointerId, x: e.clientX, y: e.clientY, base: offsetOf(b.id), active: false, last: offsetOf(b.id) };
  };
  const onMove = (b: CanvasBox) => (e: PointerEvent<SVGGElement>) => {
    const p = press.current;
    if (!p || p.id !== b.id || p.pointer !== e.pointerId) return;
    const px = e.clientX - p.x;
    const py = e.clientY - p.y;
    if (!p.active) {
      if (!isDrag(px, py, e.pointerType)) return;
      p.active = true;
      e.currentTarget.setPointerCapture(e.pointerId); // the drag goes on over the other boxes and off the map
    }
    const w = svg.current?.getBoundingClientRect().width || width;
    const k = width / w; // screen pixels to map units
    p.last = clampOffset(b, { dx: p.base.dx + px * k, dy: p.base.dy + py * k }, canvas);
    setDrag({ id: b.id, o: p.last });
  };
  // a fast flick from near an edge leaves the box before the first move reaches it: take the pointer then
  const onLeave = (b: CanvasBox) => (e: PointerEvent<SVGGElement>) => {
    const p = press.current;
    if (p && p.id === b.id && p.pointer === e.pointerId && !p.active && e.buttons & 1) e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onUp = (b: CanvasBox) => (e: PointerEvent<SVGGElement>) => {
    const p = press.current;
    if (!p || p.id !== b.id || p.pointer !== e.pointerId) return;
    press.current = null;
    if (!p.active) return; // a click: the link under it does its work
    if (e.type === "pointerup") commit(b.id, p.last);
    setDrag(null);
    // the click that ends a drag must not open the record under it; the flag lives only until that click is over
    swallow.current = true;
    setTimeout(() => (swallow.current = false), 0);
  };
  const onClick = (e: MouseEvent) => {
    if (!swallow.current) return;
    swallow.current = false;
    e.preventDefault();
    e.stopPropagation();
  };
  const onKey = (b: CanvasBox) => (e: KeyboardEvent<SVGGElement>) => {
    const steps: Record<string, [number, number] | undefined> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const step = steps[e.key];
    if (!step || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    const o = offsetOf(b.id);
    commit(b.id, clampOffset(b, { dx: o.dx + step[0] * NUDGE, dy: o.dy + step[1] * NUDGE }, canvas));
  };

  return (
    <div ref={frame}>
      {/* the toolbar keeps its place whether or not a box has moved */}
      <div className="mb-2 flex min-h-8 items-center justify-between gap-3 text-[12.5px] text-ink-3 pointer-coarse:min-h-11">
        <span className="min-w-0 truncate">Drag a box to move it, or focus it and press Shift + an arrow key. Your layout stays in this browser.</span>
        <button
          type="button"
          disabled={!moved}
          onClick={() => writeStore(key, null)}
          className="inline-flex min-h-8 shrink-0 items-center rounded-[7px] bg-surface px-2.5 font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken disabled:text-ink-3 disabled:opacity-60 disabled:hover:bg-surface pointer-coarse:min-h-11"
        >
          Reset layout
        </button>
      </div>
      <svg ref={svg} viewBox={`0 0 ${width} ${height}`} style={room === null ? { maxWidth: least } : undefined} className="block h-auto w-full select-none" role="group" aria-label="Live map: the Bridge, its hosts and their slots, GitHub">
        <defs>
          <pattern id={gridId} width="24" height="24" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r="1" fill="var(--color-line)" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill={`url(#${gridId})`} />

        {/* Wires first, so boxes sit on top. They are cut from the boxes' current places. */}
        {wires.map(({ key: k, from, to, ...style }) => {
          const a = placed.get(from.box);
          const b = placed.get(to.box);
          if (!a || !b) return null;
          return <Wire key={k} {...wireEnds(a, b, from.dy, to.dy)} {...style} />;
        })}

        {boxes.map((b) => {
          const o = offsetOf(b.id);
          return (
            <g
              key={b.id}
              transform={`translate(${b.x + o.dx} ${b.y + o.dy})`}
              data-box={b.id}
              data-moved={o.dx !== 0 || o.dy !== 0 ? "" : undefined}
              className={drag?.id === b.id ? "cursor-grabbing" : "cursor-grab"}
              style={{ touchAction: "none" }}
              onPointerDown={onDown(b)}
              onPointerMove={onMove(b)} onPointerLeave={onLeave(b)}
              onPointerUp={onUp(b)}
              onPointerCancel={onUp(b)}
              onClickCapture={onClick}
              onKeyDown={onKey(b)}
              onDragStart={(e) => e.preventDefault()}
            >
              {b.face}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
