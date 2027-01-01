/** One line per change of a queue (`npm run test:api`). Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { activityLine } from "./activity-rules.ts";

const e = (kind: string, result: Record<string, unknown> | null = null, more: Record<string, unknown> = {}) => ({ kind, data: { queue_id: "q_a", changed: true, requested_by: "cloud:mem_1", ...more }, createdBy: "cloud", args: { name: "rush" }, result: result && { result } });

test("a change asked here says from what to what", () => {
  assert.deepEqual(activityLine(e("cloud.queue_set", { old: { weight: 2, max_running: null }, new: { weight: 3, max_running: 4 } })), { what: "settings changed", change: "most running no limit → 4, weight 2 → 3", who: "cloud:mem_1" });
  assert.equal(activityLine(e("cloud.queue_renamed", { old_name: "slow" })).change, "slow → rush");
  assert.equal(activityLine(e("cloud.queue_assigned", { old_projects: { web: "q_def" } }), { q_def: "default" }).change, "web from default");
  assert.equal(activityLine(e("cloud.queue_paused", { until: null })).change, "until resumed");
});

test("an event without its request says what, not from what; an unknown kind is kept as text", () => {
  assert.deepEqual(activityLine({ ...e("cloud.queue_set"), data: { queue_id: "q_a" } }), { what: "settings changed", change: null, who: "cloud" });
  assert.equal(activityLine(e("cloud.queue_split_up")).what, "queue split up");
  assert.equal(activityLine(e("cloud.queue_resumed", null, { changed: false })).change, "no change");
});
