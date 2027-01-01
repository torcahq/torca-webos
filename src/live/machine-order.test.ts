import assert from "node:assert/strict";
import { test } from "node:test";

import { hostWord } from "./format.ts";
import { hostWhy } from "./host-load.ts";
import { problemsFirst } from "./machine-order.ts";

const load = { cpu_pct: null, mem_pct: null, memory_free_gb: null, memory_total_gb: null, slots_max: null, busy: null, busy_reason: null };
const h = (name: string, more = {}) => ({
  name, stale: false, runners: [{ authenticated: true }], draining: false, accepting: true, slotsUsed: 0, slotsLimit: 4, guards: [], pause: undefined,
  reportAgeS: 5, ageNowS: 5, load, now: new Date(), ...more,
});

test("an offline, a paused, a draining, a full and a never-reported machine each get their word", () => {
  assert.equal(hostWord(h("a", { stale: true })), "offline");
  assert.equal(hostWord(h("b", { accepting: false, pause: { scope: "host:b" } })), "paused");
  assert.equal(hostWord(h("c", { draining: true, accepting: false })), "paused");
  assert.equal(hostWord(h("d", { slotsUsed: 4 })), "running");
  assert.equal(hostWord(h("e", { stale: true, reportAgeS: null, ageNowS: null })), "offline");
});

test("the line under a machine says why, and never invents a cause", () => {
  assert.match(hostWhy(h("a", { stale: true, ageNowS: 300 }) as never) ?? "", /^offline: last report/);
  assert.equal(hostWhy(h("e", { stale: true, reportAgeS: null, ageNowS: null }) as never), "offline: no report time");
  assert.match(hostWhy(h("c", { draining: true, accepting: false, slotsUsed: 2 }) as never) ?? "", /finishing 2 jobs/);
  assert.match(hostWhy(h("c", { draining: true, accepting: false }) as never) ?? "", /empty, ready for maintenance/);
});

test("problems come first, then names", () => {
  const rows = [
    { name: "z", status: "idle" },
    { name: "b", status: "running" },
    { name: "y", status: "offline" },
    { name: "x", status: "paused" },
    { name: "a", status: "no new work" },
  ];
  assert.deepEqual(problemsFirst(rows).map((r) => r.name), ["a", "x", "y", "b", "z"]);
});
