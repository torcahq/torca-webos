/**
 * Where the boxes of the Live map sit once a person has dragged them. Pure functions, no React: the tests run this file
 * directly with Node (plain relative imports only).
 *
 * A stored position is an offset from the box's default place, not an absolute place: a box that grows (a host with
 * more slots) or a new host keeps its default place, and an old value never pins a box to where the default no longer is.
 */
export type Offset = { dx: number; dy: number };
export type Layout = Record<string, Offset>;
export type Placed = { id: string; x: number; y: number; w: number; h: number };
export type Canvas = { w: number; h: number };

/** Pointer travel (screen pixels) below which a press is still a click. */
export const DRAG_PX = { mouse: 4, touch: 8 } as const;
/** Arrow-key step, in map units, for the focused box (with Shift). */
export const NUDGE = 12;
/** How far a stored box may stick out of the canvas before the value is ignored (map units). */
const SLACK = 8;

export const ZERO: Offset = { dx: 0, dy: 0 };
export const layoutKey = (workspace: string) => `torca-live-map:${workspace}`;

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const round = (v: number) => Math.round(v * 10) / 10;

/** The nearest offset that keeps the whole box on the canvas. */
export function clampOffset(b: Placed, o: Offset, c: Canvas): Offset {
  const lim = (v: number, lo: number, hi: number) => round(Math.min(Math.max(v, lo), Math.max(lo, hi)));
  return { dx: lim(o.dx, -b.x, c.w - b.w - b.x), dy: lim(o.dy, -b.y, c.h - b.h - b.y) };
}

/** Is the box, moved by `o`, on the canvas (give or take a few units)? */
const onCanvas = (b: Placed, o: Offset, c: Canvas) =>
  b.x + o.dx >= -SLACK && b.y + o.dy >= -SLACK && b.x + o.dx + b.w <= c.w + SLACK && b.y + o.dy + b.h <= c.h + SLACK;

/**
 * The stored layout for the boxes that exist now. Anything broken (not JSON, wrong shape, not a finite number) or
 * off the canvas is dropped, so that box sits at its default place; other boxes keep theirs. Boxes not in the
 * stored value (a new host) have no entry: their default place.
 */
export function parseLayout(raw: string | null | undefined, boxes: Placed[], canvas: Canvas): Layout {
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return {};
  const out: Layout = {};
  for (const b of boxes) {
    if (!Object.prototype.hasOwnProperty.call(v, b.id)) continue;
    const e = (v as Record<string, unknown>)[b.id];
    if (typeof e !== "object" || e === null) continue;
    const { dx, dy } = e as Record<string, unknown>;
    if (!finite(dx) || !finite(dy)) continue;
    const o = { dx: round(dx), dy: round(dy) };
    if (onCanvas(b, o, canvas) && (o.dx !== 0 || o.dy !== 0)) out[b.id] = o;
  }
  return out;
}

/** `layout` with one box set to `o`; a box back at its default place has no entry. Returns the JSON to store, or null when nothing is moved. */
export function withOffset(layout: Layout, id: string, o: Offset): string | null {
  const next = { ...layout };
  if (o.dx === 0 && o.dy === 0) delete next[id];
  else next[id] = o;
  return Object.keys(next).length ? JSON.stringify(next) : null;
}

/** Pointer travel from the press: still a click, or a drag? */
export const isDrag = (dxPx: number, dyPx: number, pointer: string) => Math.hypot(dxPx, dyPx) >= (pointer === "touch" ? DRAG_PX.touch : DRAG_PX.mouse);

export type Anchor = { box: string; dy: number };

/**
 * Where a wire from `a` to `b` leaves and arrives: the sides of the two boxes that face each other, at the heights the
 * anchors name. Follows the boxes wherever they are dragged.
 */
export function wireEnds(a: Placed, b: Placed, ay: number, by: number) {
  const left = a.x + a.w / 2 <= b.x + b.w / 2;
  return { x1: left ? a.x + a.w : a.x, y1: a.y + ay, x2: left ? b.x : b.x + b.w, y2: b.y + by };
}

/** The default places on a page `extra` units wider than the map: each box moves by its side's part of the extra room. */
export const spread = <B extends Placed & { side: number }>(boxes: B[], extra: number): B[] => (extra > 0 ? boxes.map((b) => ({ ...b, x: b.x + Math.round(extra * b.side) })) : boxes);
