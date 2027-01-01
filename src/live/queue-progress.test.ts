import assert from "node:assert/strict";
import { test } from "node:test";

import {
  barLabel, countsOf, doneLine, emptyCounts, everyOf, filterCounts, filterOf, groupOf, groupQueues, KNOWN_STATES, needsLine, needsOf, nextLine, segmentOf, STATES_OF, totalOf,
} from "./queue-progress.ts";
import { hiddenSlots } from "./row-map.ts";

const NOW = new Date("2026-12-31T12:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString();

test("every ticket state is one part of the bar; cancelled is not a part", () => {
  const parts = Object.fromEntries(["done", "in_review", "claimed", "running", "ready", "retry", "held", "blocked", "cancelled", "weird"].map((s) => [s, segmentOf(s)]));
  assert.deepEqual(parts, { done: "done", in_review: "review", claimed: "running", running: "running", ready: "ready", retry: "ready", held: "held", blocked: "blocked", cancelled: "cancelled", weird: "other" });
});

test("counts: n of m done leaves cancelled tickets out, and the chips add up to every ticket", () => {
  const c = countsOf({ done: 4, in_review: 2, running: 2, claimed: 1, ready: 1, held: 2, blocked: 1, cancelled: 3, mystery: 1 });
  assert.equal(totalOf(c), 14);
  assert.equal(everyOf(c), 17);
  assert.equal(doneLine(c), "4 of 14 done");
  assert.equal(needsOf(c), 3);
  const chips = filterCounts(c);
  assert.equal(chips.needs + chips.running + chips.review + chips.ready + chips.done + chips.cancelled + chips.other, everyOf(c));
  assert.equal(barLabel(c), "14 tickets: 4 done, 2 in review, 3 running, 1 ready, 2 held, 1 blocked, 1 other");
  assert.equal(barLabel(emptyCounts()), "0 tickets");
  assert.equal(barLabel(countsOf({ done: 1 })), "1 ticket: 1 done");
});

test("the state filter: only known names; `other` is every state no chip names", () => {
  assert.equal(filterOf("needs"), "needs");
  assert.equal(filterOf("; drop table"), null);
  assert.equal(filterOf(undefined), null);
  assert.deepEqual(STATES_OF.needs, ["blocked", "held"]);
  assert.deepEqual(STATES_OF.other, []);
  assert.ok(KNOWN_STATES.includes("in_review") && !KNOWN_STATES.includes("mystery"));
});

test("the list's groups: needs you first, finished for a week", () => {
  assert.equal(groupOf(countsOf({ done: 3, blocked: 1 }), null, NOW), "needs");
  assert.equal(groupOf(countsOf({ done: 3, held: 2 }), null, NOW), "needs");
  assert.equal(groupOf(countsOf({ done: 3, running: 1 }), null, NOW), "working");
  assert.equal(groupOf(emptyCounts(), null, NOW), "working", "no ticket yet: still working");
  assert.equal(groupOf(countsOf({ done: 3, cancelled: 2 }), new Date(day(2)), NOW), "finished", "cancelled tickets do not stop a queue being finished");
  assert.equal(groupOf(countsOf({ done: 3 }), new Date(day(9)), NOW), null, "finished more than 7 days ago");
});

test("what needs doing: a person first, then what is going on", () => {
  assert.deepEqual(needsLine(countsOf({ blocked: 1, held: 2, running: 3 }), false), { text: "✕ 1 stopped · 2 held", tone: "needs" });
  assert.deepEqual(needsLine(countsOf({ held: 5 }), false), { text: "✕ 5 wait for approval", tone: "needs" });
  assert.deepEqual(needsLine(countsOf({ held: 1 }), false), { text: "✕ 1 waits for approval", tone: "needs" });
  assert.equal(needsLine(countsOf({ running: 2, ready: 3 }), false).text, "2 running");
  assert.equal(needsLine(countsOf({ running: 2 }), true).text, "Paused");
  assert.equal(needsLine(countsOf({ done: 14 }), false).text, "All done");
  assert.equal(needsLine(emptyCounts(), false).text, "No tickets yet");
});

test("the grouping sorts each group and uses the newest ticket change", () => {
  const q = (id: string, priority: string, byState: Record<string, number>, lastChange: string | null, extra = {}) => ({ id, name: id, tags: [], paused: false, priority, changedAt: null, progress: { byState, about: `about ${id}`, lastChange }, ...extra });
  const g = groupQueues(
    [
      q("low-run", "low", { running: 1 }, day(0)),
      q("high-run", "high", { running: 1 }, day(3)),
      q("stuck-old", "normal", { blocked: 1 }, day(5)),
      q("stuck-new", "normal", { blocked: 1 }, day(1)),
      q("fin-new", "normal", { done: 2 }, day(1)),
      q("fin-old", "normal", { done: 2 }, day(10)),
      q("fin-mid", "normal", { done: 2 }, day(4)),
      { id: "bare", name: "bare", tags: [], paused: false, priority: "normal", changedAt: day(0) },
    ],
    NOW,
  );
  assert.deepEqual(g.needs.map((x) => x.id), ["stuck-new", "stuck-old"]);
  assert.deepEqual(g.working.map((x) => x.id), ["high-run", "bare", "low-run"].sort((a, b) => ["high-run", "bare", "low-run"].indexOf(a) - ["high-run", "bare", "low-run"].indexOf(b)));
  assert.deepEqual(g.finished.map((x) => x.id), ["fin-new", "fin-mid"]);
  assert.equal(g.working.find((x) => x.id === "bare")?.about, null);
});

test("why / what happens next, one phrase for each state", () => {
  const t = (state: string, more = {}) => nextLine({ state, afterIds: [], prUrl: null, machine: null, reason: null, position: null, ...more });
  assert.equal(t("blocked"), "Stopped: needs you");
  assert.equal(t("held"), "Waits for your approval");
  assert.equal(t("running", { machine: "Worker 1" }), "On Worker 1");
  assert.equal(t("running"), "Waiting for a machine");
  assert.equal(t("in_review", { prUrl: "https://x/pull/1" }), "Pull request waiting");
  assert.equal(t("ready", { reason: "waits for #3" }), "waits for #3", "the Bridge's own words win");
  assert.equal(t("ready", { afterIds: [118] }), "After #118");
  assert.equal(nextLine({ state: "ready", afterIds: [118, 120], prUrl: null, machine: null, reason: null, position: null }, new Set([118])), "After #120", "a finished ticket is not waited for");
  assert.equal(t("ready", { position: 1 }), "In line to start");
  assert.equal(t("ready"), "Ready to start");
  assert.equal(t("done"), "Finished");
  assert.equal(t("cancelled"), "Cancelled");
  assert.equal(t("mystery"), null);
});

test("a ticket row hides the optional Changed slot unless a list asks for it", () => {
  assert.deepEqual(hiddenSlots(["queue"]), ["queue", "changed"]);
  assert.deepEqual(hiddenSlots(["queue"], ["changed"]), ["queue"]);
  assert.deepEqual(hiddenSlots(undefined, undefined), ["changed"]);
});
