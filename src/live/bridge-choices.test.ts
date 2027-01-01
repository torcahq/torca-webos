import assert from "node:assert/strict";
import { test } from "node:test";

import { copyState } from "../db/bridge-choices.ts";

const now = new Date("2026-12-30T10:00:00Z");
const ago = (s: number) => new Date(now.getTime() - s * 1000);

test("a Bridge's state in the menu: fresh copy live, old or failed copy offline, no copy waiting", () => {
  assert.deepEqual(copyState({ syncedAt: ago(4), lastError: null }, 60, now), { state: "live", note: "live · 4 s ago" });
  assert.deepEqual(copyState({ syncedAt: ago(10_800), lastError: null }, 60, now), { state: "offline", note: "offline · last copy 3 h ago" });
  assert.equal(copyState({ syncedAt: ago(4), lastError: "boom" }, 60, now).state, "offline");
  assert.equal(copyState({ syncedAt: null, lastError: null }, 60, now).state, "waiting");
  assert.equal(copyState({ syncedAt: new Date(0), lastError: null }, 60, now).state, "waiting");
});
