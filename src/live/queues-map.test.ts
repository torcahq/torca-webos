/** The plain rules of the queue screens (`npm run test:api`). */
import assert from "node:assert/strict";
import { test } from "node:test";

import { aboutWhen, COMMANDS, PLAN_VERSION, planState, queuesState, queueWord, restoreLeft, versionAtLeast } from "./queues-map.ts";

test("versions: dotted numbers compared, a suffix ignored, unknown is not new enough", () => {
  assert.equal(versionAtLeast("1.6.0", PLAN_VERSION), true);
  assert.equal(versionAtLeast("1.10.0", "1.6.0"), true);
  assert.equal(versionAtLeast("1.5.3", "1.6.0"), false);
  assert.equal(versionAtLeast("1.6", "1.6.0"), true);
  assert.equal(versionAtLeast("1.6.0rc1", "1.6.0"), true);
  assert.equal(versionAtLeast(null, "1.6.0"), false);
  assert.equal(versionAtLeast("dev", "1.6.0"), false);
});

test("plan state: offline first, then too old, then the plan's own old mark; empty plan is live", () => {
  const base = { offline: false, heads: [{ old: false }], versions: ["1.6.0"], anyPlan: true };
  assert.equal(planState(base), "live");
  assert.equal(planState({ ...base, heads: [{ old: true }] }), "old");
  assert.equal(planState({ ...base, offline: true, heads: [{ old: true }] }), "offline");
  assert.equal(planState({ offline: false, heads: [], versions: ["1.5.3"], anyPlan: false }), "too-old");
  // a new Bridge that has not sent a plan yet, or one of unknown version: not called too old
  assert.equal(planState({ offline: false, heads: [], versions: ["1.6.1"], anyPlan: false }), "none");
  assert.equal(planState({ offline: false, heads: [], versions: [null], anyPlan: false }), "none");
  // one old Bridge beside a new one that sent a plan: the screen works from the plan
  assert.equal(planState({ offline: false, heads: [{ old: false }], versions: ["1.5.3", "1.6.0"], anyPlan: true }), "live");
});

test("queues state: a Bridge that sends a plan but no queues is too old for queues; with queues all is live", () => {
  assert.equal(queuesState({ offline: false, anyQueues: true, versions: ["1.5.5"] }), "live");
  assert.equal(queuesState({ offline: false, anyQueues: false, versions: ["1.5.4"] }), "too-old");
  assert.equal(queuesState({ offline: false, anyQueues: false, versions: ["1.5.5"] }), "none");
  assert.equal(queuesState({ offline: false, anyQueues: false, versions: [null] }), "none");
  assert.equal(queuesState({ offline: false, anyQueues: false, versions: [] }), "none");
  assert.equal(queuesState({ offline: true, anyQueues: true, versions: ["1.5.5"] }), "offline");
});

test("about when: to the minute, a dash when unknown, now when due", () => {
  const now = new Date("2026-12-22T10:00:00Z");
  assert.equal(aboutWhen("2026-12-22T10:12:00Z", now), "~12 min");
  assert.equal(aboutWhen("2026-12-22T11:05:00Z", now), "~1 h 05 min");
  assert.equal(aboutWhen("2026-12-22T12:00:00Z", now), "~2 h");
  assert.equal(aboutWhen("2026-12-22T09:59:00Z", now), "now");
  assert.equal(aboutWhen(null, now), "—");
  assert.equal(aboutWhen("soon", now), "—");
});

test("restore time left counts 7 days from deletion", () => {
  const now = new Date("2026-12-22T10:00:00Z");
  assert.equal(restoreLeft("2026-12-20T10:00:00Z", now), "5 d 0 h left");
  assert.equal(restoreLeft("2026-12-15T09:30:00Z", now), "less than an hour left");
});

test("commands name a queue only by a name torca allows, else by its id; nothing a shell could read otherwise", () => {
  assert.equal(queueWord({ id: "q_a1", name: "fast-lane" }), "fast-lane");
  for (const name of ["-x", "--help", "a b'c", "a;b", "$(id)", "a\nb", "a\u001b[31m", "A", "", "a-", "a\u202eb"]) assert.equal(queueWord({ id: "q_a1", name }), "q_a1", JSON.stringify(name));
  const q = { id: "q_a1", name: "night ly" };
  assert.equal(COMMANDS.tagAdd({ id: "q_a1", name: "white-snow" }), "torca queue tag add white-snow");
  assert.equal(COMMANDS.approve(42), "torca ticket approve 42");
  assert.equal(COMMANDS.moveTop(42), "torca ticket move 42 --top");
  const all = [COMMANDS.approve(1), COMMANDS.hold(1), COMMANDS.priority(1), COMMANDS.moveTop(1), COMMANDS.assignTicket(q), COMMANDS.newQueue(), COMMANDS.tagAdd(q), COMMANDS.limit(q), COMMANDS.restore(q), COMMANDS.reopen(q), COMMANDS.show(q),
    COMMANDS.moveBottom(1), COMMANDS.moveBefore(1, 2), COMMANDS.priorityTo(1, "urgent"), COMMANDS.pauseHost("worker-1"), COMMANDS.resumeHost("worker-1")];
  assert.equal(all.length, Object.keys(COMMANDS).length);
  for (const cmd of all) assert.match(cmd ?? "", /^torca [a-z0-9_ :.-]+$/);
  for (const bad of ["a;b", "$(id)", "-x", "a b"]) {
    assert.equal(COMMANDS.pauseHost(bad), null, bad); // never plain `torca pause`: that is the whole pool
    assert.equal(COMMANDS.resumeHost(bad), null, bad);
  }
});
