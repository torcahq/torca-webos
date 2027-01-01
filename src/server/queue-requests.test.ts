/** The queue requests' arguments and their Undo, built from the Bridge's results (torca docs/cloud-protocol.md). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkArgs, reverseOf, RULES, QUEUE_NAMES } from "./requests.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const at = new Date("2026-12-16T10:00:00Z");

test("every queue request is for admins only", () => {
  assert.deepEqual(QUEUE_NAMES.sort(), ["queue.add", "queue.assign", "queue.delete", "queue.pause", "queue.rename", "queue.restore", "queue.resume", "queue.set"]);
  for (const n of QUEUE_NAMES) assert.equal(RULES[n].role, "admin", n);
});

test("queue arguments are strict and name queues by id", () => {
  assert.deepEqual(checkArgs("queue.add", { name: null, priority: "normal", weight: 1, max_running: null, projects: [] })?.args, { name: null, priority: "normal", weight: 1, max_running: null, projects: [] });
  assert.equal(checkArgs("queue.add", { name: null, priority: "urgent", weight: 1, max_running: null, projects: [] }), null);
  assert.equal(checkArgs("queue.add", { name: null, priority: "normal", weight: 0, max_running: null, projects: [] }), null);
  assert.equal(checkArgs("queue.add", { name: null, priority: "normal", weight: 1, max_running: null, projects: ["a", "a"] }), null);
  assert.equal(checkArgs("queue.set", { queue: "nightly", weight: 2 }), null, "a name is not an id");
  assert.equal(checkArgs("queue.set", { queue: "q_n" }), null, "one setting at least");
  assert.equal(checkArgs("queue.set", { queue: "q_n", priority: null }), null);
  assert.equal(checkArgs("queue.set", { queue: "q_n", default: false }), null);
  assert.deepEqual(checkArgs("queue.set", { queue: "q_n", max_running: null })?.args, { queue: "q_n", max_running: null }, "null: no limit");
  assert.ok(!Object.hasOwn(checkArgs("queue.set", { queue: "q_n", weight: 3 })!.args, "max_running"), "left out stays left out");
  assert.equal(checkArgs("queue.rename", { queue: "q_n", name: "" }), null);
  assert.equal(checkArgs("queue.assign", { queue: "q_n" }), null, "a project or a ticket at least");
  assert.deepEqual(checkArgs("queue.assign", { queue: "q_n", ticket_ids: [42] })?.args, { queue: "q_n", projects: [], ticket_ids: [42] });
  assert.equal(checkArgs("queue.pause", { queue: "q_n", until: "tomorrow" }), null);
  assert.ok(checkArgs("queue.pause", { queue: "q_n", until: "2026-12-17T10:00:00Z" }));
  assert.equal(checkArgs("queue.delete", { queue: "q_n", also: 1 }), null);
});

test("Undo of every queue request uses the old values in the result", () => {
  const golden = JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", "sync_queue_results.json"), "utf8")).results as { state: string; result: Record<string, unknown> }[];
  const rev = (name: string, result: Record<string, unknown>) => reverseOf({ name, args: {}, result, createdAt: at, now: at });
  const guard = { expect: { changed_at: "2026-12-16T10:00:08.120000+00:00" } };
  // queue.add: each project back to its old queue, then the queue away
  assert.deepEqual(rev("queue.add", golden[0].result), [
    { name: "queue.assign", args: { queue: "q_d3f4ul", projects: ["api"] } },
    { name: "queue.delete", args: { queue: "q_7fk2mz" }, ...guard },
  ]);
  assert.deepEqual(rev("queue.set", golden[1].result), [{ name: "queue.set", args: { queue: "q_7fk2mz", weight: 2 }, ...guard }]);
  assert.deepEqual(rev("queue.set", { queue: "q_a", changed: true, changed_at: "t", old: { max_running: null }, new: { max_running: 3 } }), [{ name: "queue.set", args: { queue: "q_a", max_running: null }, expect: { changed_at: "t" } }], "a limit that was none comes back as none");
  assert.deepEqual(rev("queue.set", { queue: "q_a", changed: true, old: {}, new: { default: true }, default_was: "q_def" }), [{ name: "queue.set", args: { queue: "q_def", default: true } }]);
  assert.deepEqual(rev("queue.rename", { queue: "q_a", name: "overnight", changed: true, changed_at: "t", old_name: "nightly" }), [{ name: "queue.rename", args: { queue: "q_a", name: "nightly" }, expect: { changed_at: "t" } }]);
  assert.deepEqual(rev("queue.delete", { queue: "q_a", changed: true, changed_at: "t", moved_projects: 2, moved_tickets: 5, moved_to: "q_def" }), [{ name: "queue.restore", args: { queue: "q_a" }, expect: { changed_at: "t" } }]);
  assert.deepEqual(rev("queue.restore", { queue: "q_a", changed: true, changed_at: "t" }), [{ name: "queue.delete", args: { queue: "q_a" }, expect: { changed_at: "t" } }]);
  assert.deepEqual(rev("queue.restore", golden[6].result), [], "a restore that changed nothing has no Undo");
  assert.deepEqual(rev("queue.assign", golden[3].result), [{ name: "queue.assign", args: { queue: "q_d3f4ul", projects: ["web"], ticket_ids: [42] } }]);
  assert.deepEqual(rev("queue.pause", golden[4].result), [], "a pause that is set is lifted by Resume only");
  assert.deepEqual(rev("queue.resume", golden[5].result), [{ name: "queue.pause", args: { queue: "q_7fk2mz", until: null } }]);
  assert.deepEqual(rev("queue.resume", { ...golden[5].result, changed: false }), []);
  const until = (ms: number) => new Date(at.getTime() + ms).toISOString();
  assert.deepEqual(rev("queue.resume", { ...golden[5].result, until: until(60_000) }), [{ name: "queue.pause", args: { queue: "q_7fk2mz", until: until(60_000) } }]);
  assert.deepEqual(rev("queue.resume", { ...golden[5].result, until: until(-1) }), [], "a pause that has run out never comes back without an end");
  // every Undo is itself a valid request
  for (const [i, n] of [[0, "queue.add"], [1, "queue.set"], [3, "queue.assign"], [5, "queue.resume"]] as const)
    for (const s of rev(n, golden[i].result)) assert.ok(checkArgs(s.name, s.args), `${n} → ${s.name}`);
});
