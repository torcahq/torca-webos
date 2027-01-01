import assert from "node:assert/strict";
import { test } from "node:test";

import { isKnown, knownMark } from "./known.ts";
import { refusePassword, refuseUserId } from "./rules.ts";
import { BUSY, makeTries, PER_NAME, SLOW_MS } from "./tries.ts";

test("one name gets so many tries a minute, whatever its case; a right password clears them", () => {
  let t = 0;
  const x = makeTries(() => t);
  for (let i = 0; i < PER_NAME; i++) assert.equal(x.begin(i % 2 ? "Ann" : "ann ").ok, true);
  assert.equal(x.begin("ANN").ok, false);
  assert.equal(x.begin("bob").ok, true, "another name is not held up");
  x.clear("Ann");
  assert.equal(x.begin("ann").ok, true);
  for (let i = 1; i < PER_NAME; i++) x.begin("ann");
  assert.equal(x.begin("ann").ok, false);
  t = 60_001;
  assert.equal(x.begin("ann").ok, true, "a minute later it goes again");
});

test("a flood of made-up names slows a new name down, never refuses it", () => {
  const x = makeTries(() => 0);
  for (let i = 0; i < BUSY; i++) assert.deepEqual(x.begin(`n${i}`), { ok: true, waitMs: 0 });
  for (let i = 0; i < 500; i++) x.begin(`m${i}`);
  assert.deepEqual(x.begin("ann"), { ok: true, waitMs: SLOW_MS });
});

test("a known browser: only the mark made for this name with this key", () => {
  assert.equal(isKnown("Ann", knownMark("ann", "k"), "k"), true);
  for (const c of [undefined, "", "x", knownMark("bob", "k"), knownMark("ann", "other")]) assert.equal(isKnown("ann", c, "k"), false);
});

test("user IDs and passwords: what is refused", () => {
  for (const ok of ["ann", "Ann.B-2_x", "a1"]) assert.equal(refuseUserId(ok), null, ok);
  for (const no of ["", "a", "-ann", "ann b", "ann@x", "a".repeat(33), 7]) assert.ok(refuseUserId(no), String(no));
  assert.equal(refusePassword("0123456789"), null);
  for (const no of ["short", "x".repeat(129), undefined]) assert.ok(refusePassword(no));
});
