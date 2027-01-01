/** Contiguous log lines (src/ingest/logs.ts), without a database. Run with `npm run test:api`. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { allSegments, type ChunkMeta, nextOffset, segments } from "./logs.ts";

const c = (offset: number, n: number, more: Partial<ChunkMeta> = {}): ChunkMeta => ({ offset, n, end: false, tail: false, ...more });

test("chunks in wrong order read correctly (pure)", () => {
  assert.equal(nextOffset([c(4, 2), c(2, 2)]), 0, "nothing from line 0 yet");
  assert.deepEqual(segments([c(4, 2), c(2, 2)]), [], "a block that does not start at 0 is not readable");
  assert.equal(nextOffset([c(4, 2), c(2, 2), c(0, 2)]), 6);
  assert.deepEqual(segments([c(4, 2), c(0, 2), c(2, 2)]), [{ start: 0, stop: 6, end: false }]);
});

test("overlapping chunks join, a gap splits", () => {
  assert.deepEqual(allSegments([c(0, 5), c(3, 4), c(9, 1)]).map((s) => [s.start, s.stop]), [[0, 7], [9, 10]]);
  assert.equal(nextOffset([c(0, 5), c(3, 4), c(9, 1)]), 7);
});

test("a tail block is readable, and its end flag counts", () => {
  const s = segments([c(0, 3), c(100, 2, { tail: true, end: true })]);
  assert.deepEqual(s, [{ start: 0, stop: 3, end: false }, { start: 100, stop: 102, end: true }]);
  assert.equal(nextOffset([c(100, 2, { tail: true })]), 0);
});
