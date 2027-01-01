import assert from "node:assert/strict";
import { test } from "node:test";

import { clampOffset, isDrag, layoutKey, parseLayout, withOffset, wireEnds, type Placed, spread } from "./map-layout.ts";

const canvas = { w: 1160, h: 500 };
const boxes: Placed[] = [
  { id: "bridge", x: 16, y: 100, w: 290, h: 200 },
  { id: "host:a", x: 440, y: 16, w: 458, h: 200 },
];

test("a good stored layout is read, rounded", () => {
  const raw = JSON.stringify({ bridge: { dx: 10.04, dy: -20 }, "host:a": { dx: 0, dy: 40 } });
  assert.deepEqual(parseLayout(raw, boxes, canvas), { bridge: { dx: 10, dy: -20 }, "host:a": { dx: 0, dy: 40 } });
});

test("broken values are ignored, one box at a time", () => {
  for (const raw of [null, "", "{", "[]", "null", "42", '"x"']) assert.deepEqual(parseLayout(raw, boxes, canvas), {});
  const raw = '{"bridge":{"dx":"5","dy":1},"host:a":{"dx":null,"dy":0},"x":1}';
  assert.deepEqual(parseLayout(raw, boxes, canvas), {});
  assert.deepEqual(parseLayout('{"bridge":{"dx":1e999,"dy":0},"host:a":{"dx":5,"dy":5}}', boxes, canvas), { "host:a": { dx: 5, dy: 5 } });
});

test("a box far off the canvas goes back to its default place; the others stay", () => {
  const raw = JSON.stringify({ bridge: { dx: 5000, dy: 0 }, "host:a": { dx: -400, dy: 10 } });
  assert.deepEqual(parseLayout(raw, boxes, canvas), { "host:a": { dx: -400, dy: 10 } });
  assert.deepEqual(parseLayout(JSON.stringify({ bridge: { dx: 0, dy: -9999 } }), boxes, canvas), {});
});

test("a box that is gone or new is not an error", () => {
  assert.deepEqual(parseLayout('{"host:gone":{"dx":1,"dy":1}}', boxes, canvas), {});
  assert.deepEqual(parseLayout('{"__proto__":{"dx":1,"dy":1},"constructor":{"dx":1,"dy":1}}', boxes, canvas), {});
});

test("dragging stops at the canvas edge", () => {
  assert.deepEqual(clampOffset(boxes[0], { dx: -500, dy: 9999 }, canvas), { dx: -16, dy: 200 });
  assert.deepEqual(clampOffset(boxes[1], { dx: 9999, dy: -9999 }, canvas), { dx: 262, dy: -16 });
});

test("a box back at its default place has no entry; nothing moved stores nothing", () => {
  assert.equal(withOffset({ bridge: { dx: 5, dy: 5 } }, "bridge", { dx: 0, dy: 0 }), null);
  assert.equal(withOffset({ bridge: { dx: 5, dy: 5 } }, "host:a", { dx: 0, dy: 0 }), '{"bridge":{"dx":5,"dy":5}}');
  assert.equal(withOffset({}, "bridge", { dx: 1, dy: 2 }), '{"bridge":{"dx":1,"dy":2}}');
});

test("a small movement is still a click; touch needs more", () => {
  assert.equal(isDrag(2, 2, "mouse"), false);
  assert.equal(isDrag(4, 0, "mouse"), true);
  assert.equal(isDrag(5, 0, "touch"), false);
  assert.equal(isDrag(0, 8, "touch"), true);
});

test("a wire uses the sides that face each other, wherever the boxes are", () => {
  const bridge = boxes[0];
  const host = boxes[1];
  assert.deepEqual(wireEnds(host, bridge, 32, 70), { x1: 440, y1: 48, x2: 306, y2: 170 });
  const moved = { ...host, x: -100 }; // dragged to the left of the Bridge
  assert.deepEqual(wireEnds(moved, bridge, 32, 70), { x1: 358, y1: 48, x2: 16, y2: 170 });
});

test("the key names the workspace", () => {
  assert.notEqual(layoutKey("a"), layoutKey("b"));
});

test("a wider page moves the boxes apart by their side and never changes their size", () => {
  const b = (id: string, x: number, side: number) => ({ id, x, y: 0, w: 100, h: 50, side });
  const boxes = [b("left", 16, 0), b("middle", 440, 0.5), b("right", 960, 1)];
  assert.deepEqual(spread(boxes, 600).map((o) => [o.x, o.w]), [[16, 100], [740, 100], [1560, 100]]);
  assert.equal(spread(boxes, 0), boxes);
  assert.equal(spread(boxes, -200), boxes);
});
