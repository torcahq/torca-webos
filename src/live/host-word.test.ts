import assert from "node:assert/strict";
import { test } from "node:test";

import { hostWord, toolsOf, whyNoWork } from "./format.ts";

const ok = { name: "pause", ok: true, detail: "no active pause applies" };
const host = (guards: { name: string; ok: boolean; detail: string | null }[], more = {}) =>
  ({ stale: false, runners: [{ authenticated: true }], draining: false, accepting: false, slotsUsed: 15, guards, ...more });

test("a host short of memory is not called paused", () => {
  const h = host([ok, { name: "memory_free", ok: false, detail: "13.1 GB available, need 14" }]);
  assert.equal(hostWord(h), "no new work");
  assert.deepEqual(whyNoWork(h), { pause: false, text: "low memory", detail: "13.1 GB available, need 14" });
});

test("only a pause is called paused, also when another check fails", () => {
  assert.equal(hostWord(host([{ name: "memory_free", ok: false, detail: null }, { name: "pause", ok: false, detail: "project paused" }])), "paused");
});

test("a check that only warns is not the reason, and no reason is said plainly", () => {
  assert.equal(whyNoWork(host([ok, { name: "forge_tokens", ok: false, detail: null }]))?.text, "no reason reported");
  assert.equal(whyNoWork(host([]))?.text, "no reason reported");
  assert.equal(whyNoWork(host([{ name: "runner_auth:claude", ok: false, detail: null }]))?.text, "check failed: runner auth claude");
});

test("a host that takes work or drains has no reason", () => {
  assert.equal(whyNoWork(host([], { accepting: true })), undefined);
  assert.equal(hostWord(host([], { accepting: true })), "running");
  assert.equal(hostWord(host([], { draining: true })), "paused");
});

test("missing tools are shown, and are never the reason a host takes no work", () => {
  const gone = { name: "tools", ok: false, detail: "missing: bun, psql (route web)" };
  assert.deepEqual(toolsOf(host([gone])), { ok: false, text: "missing: bun, psql (route web)" });
  assert.deepEqual(toolsOf(host([{ name: "tools", ok: true, detail: "present: bun" }])), { ok: true, text: "all present" });
  assert.equal(toolsOf(host([ok])), undefined);
  assert.equal(whyNoWork(host([gone]))?.text, "no reason reported");
});

test("one word, paused: by a person, by torca, draining, or both; offline wins", () => {
  const pause = { by: "Alex" };
  assert.equal(hostWord(host([ok], { pause })), "paused");
  assert.equal(hostWord(host([], { draining: true, pause })), "paused");
  assert.equal(hostWord(host([], { draining: true, slotsUsed: 0 })), "paused");
  assert.equal(hostWord(host([], { draining: true, stale: true })), "offline");
  assert.equal(hostWord(host([], { draining: true, runners: [{ authenticated: false }] })), "not logged in");
  assert.ok(!["paused", "draining"].includes(hostWord(host([], { accepting: true }))));
});
