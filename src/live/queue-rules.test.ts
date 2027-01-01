import assert from "node:assert/strict";
import { test } from "node:test";

import { addArgs, doneLine, formProblems, queueCommand, setArgs, sharePct, type QueueBase, type QueueForm } from "./queue-rules.ts";

const base: QueueBase = { id: "q_night", name: "nightly", priority: "low", weight: 2, maxRunning: 3, isDefault: false };
const form = (o: Partial<QueueForm> = {}): QueueForm => ({ priority: "low", weight: "2", maxRunning: "3", ...o });

test("the share is the weight against the queues of the same priority", () => {
  assert.equal(sharePct(1, []), 100);
  assert.equal(sharePct(1, [1, 2]), 25);
  assert.equal(sharePct(NaN, [1]), 0);
});

test("the form sends no name: torca draws it", () => {
  const a = addArgs(form());
  assert.equal(a.name, null);
  assert.deepEqual(Object.keys(a).sort(), ["max_running", "name", "priority", "projects", "weight"]);
  assert.deepEqual(a.projects, [], "a queue is one piece of work: no repository is assigned to it");
  assert.ok(!("name" in form()), "the form has no name field");
});

test("the form's arguments: most running left out keeps it, emptied is null", () => {
  assert.deepEqual(addArgs(form({ maxRunning: "" })), { name: null, priority: "low", weight: 2, max_running: null, projects: [] });
  assert.deepEqual(addArgs(form({ maxRunning: " 4 " })).max_running, 4);
  assert.equal(setArgs(base, form()), null, "nothing changed: nothing to send");
  assert.deepEqual(setArgs(base, form({ maxRunning: "" })), { queue: "q_night", max_running: null }, "emptied: no limit");
  assert.deepEqual(setArgs(base, form({ weight: "5" })), { queue: "q_night", weight: 5 }, "left as it was: left out");
  assert.ok(!Object.hasOwn(setArgs(base, form({ weight: "5" }))!, "max_running"));
  assert.deepEqual(setArgs({ ...base, maxRunning: null }, form({ maxRunning: "" })), null);
  assert.deepEqual(setArgs({ ...base, maxRunning: null }, form({ maxRunning: "2", priority: "high" })), { queue: "q_night", priority: "high", max_running: 2 });
  assert.deepEqual(formProblems(form({ weight: "0", maxRunning: "x" })).weight !== undefined, true);
  assert.ok(formProblems(form({ maxRunning: "0" })).maxRunning, "0: pause instead");
  assert.deepEqual(formProblems(form()), {});
});

test("each request has its torca command; a name torca would not take gives none", () => {
  const nameOf = (id: string) => (id === "q_night" ? "nightly" : null);
  assert.equal(queueCommand("queue.add", { name: "nightly", priority: "low", weight: 2, max_running: 1, projects: ["api"] }), "torca queue add nightly --priority low --weight 2 --max-running 1 && torca queue assign nightly --project api");
  assert.equal(queueCommand("queue.add", { name: null, priority: "normal", weight: 1, max_running: null, projects: [] }), "torca queue add --priority normal --weight 1");
  assert.equal(queueCommand("queue.add", { name: "x; rm -rf", priority: "normal", weight: 1, max_running: null, projects: [] }), null);
  assert.equal(queueCommand("queue.set", { queue: "q_night", max_running: null }, nameOf), "torca queue set nightly --max-running none");
  assert.equal(queueCommand("queue.set", { queue: "q_night", default: true }, nameOf), "torca queue set nightly --default");
  assert.equal(queueCommand("queue.rename", { queue: "q_night", name: "overnight" }, nameOf), "torca queue rename nightly overnight");
  assert.equal(queueCommand("queue.delete", { queue: "q_other" }), "torca queue rm q_other", "an unknown name: the id");
  assert.equal(queueCommand("queue.restore", { queue: "q_night" }, nameOf), "torca queue restore nightly");
  assert.equal(queueCommand("queue.assign", { queue: "q_night", projects: ["api"], ticket_ids: [42] }, nameOf), "torca queue assign nightly --project api --ticket 42");
  assert.equal(queueCommand("queue.pause", { queue: "q_night", until: null }, nameOf), "torca pause queue:nightly");
  assert.equal(queueCommand("queue.resume", { queue: "q_night" }, nameOf), "torca resume queue:nightly");
});

test("the toast says what happened", () => {
  const nameOf = (id: string) => ({ q_def: "default" })[id] ?? null;
  assert.equal(doneLine("queue.delete", { queue: "q_night", name: "nightly", changed: true, moved_projects: 2, moved_tickets: 5, moved_to: "q_def" }, nameOf), "Queue nightly deleted. 2 projects and 5 waiting tickets moved to default.");
  const gone = { queue: "q_night", name: "white-snow", changed: true, moved_tickets: 0, moved_to: null };
  assert.equal(doneLine("queue.delete", { ...gone, moved_projects: 2 }, nameOf), "Queue white-snow deleted. 2 repositories have no queue of their own now.");
  assert.equal(doneLine("queue.delete", { ...gone, moved_projects: 1 }, nameOf), "Queue white-snow deleted. 1 repository has no queue of its own now.");
  assert.equal(doneLine("queue.delete", { ...gone, moved_projects: 0 }, nameOf), "Queue white-snow deleted.");
  assert.equal(doneLine("queue.add", { queue: "q_7", name: "brisk-otter", changed: true, projects: ["api"] }), "Queue brisk-otter made with 1 project.");
  assert.equal(doneLine("queue.set", { queue: "q_7", name: "brisk-otter", changed: true, old: { weight: 2 }, new: { weight: 3 } }), "Queue brisk-otter changed: share 3.");
  assert.equal(doneLine("queue.rename", { queue: "q_7", name: "overnight", changed: true, old_name: "nightly" }), "Queue nightly is now called overnight.");
  assert.equal(doneLine("queue.pause", { queue: "q_7", name: "a", changed: false }), "Queue a was paused already; its pause is kept.");
  assert.equal(doneLine("queue.assign", { queue: "q_7", name: "a", changed: true, old_projects: { web: "q_d" }, old_tickets: { 42: "q_d" } }), "1 project and 1 ticket moved to queue a.");
});
