/** The lanes of "Next to start, by queue" (`npm run test:api`). Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { decidesNothing, lanesOf, waitingWhy, type LaneCount, type LaneQueue, type LaneTicket } from "./lanes-map.ts";

const B = "b1";
const q = (id: string, more: Partial<LaneQueue> = {}): LaneQueue => ({
  bridgeId: B, id, name: id.replace(/^q_/, ""), priority: "normal", weight: 1, maxRunning: null, isDefault: false, paused: false, running: 0, ready: 1, held: 0, route: null, deletedAt: null, ...more,
});
const t = (id: number, queue: string | null, position: number, rank: number, bridgeId = B): LaneTicket => ({ bridgeId, id, title: `T${id}`, queue, position, rank, startsAt: null });
const c = (queue: string | null, n: number, more: Partial<LaneCount> = {}): LaneCount => ({ bridgeId: B, queue, code: null, inLine: true, n, reason: null, ...more });
const one = [{ id: B, name: "Main" }];

test("lanes by priority then name; columns are the ranks, labelled with the plan's positions (gaps closed)", () => {
  const [g] = lanesOf({
    queues: [q("q_b", { priority: "low" }), q("q_a"), q("q_rush", { priority: "high" })],
    // positions 2 and 5 started or went: the columns close up, each keeps its own position
    tickets: [t(10, "q_rush", 1, 1), t(11, "q_a", 3, 2), t(12, "q_rush", 4, 3), t(13, "q_b", 6, 4)],
    counts: [c("q_rush", 2), c("q_a", 1), c("q_b", 1)],
    bridges: one,
  });
  assert.equal(g.bridge, null, "one Bridge: no name");
  assert.deepEqual(g.columns, [1, 3, 4, 6]);
  assert.deepEqual(g.lanes.map((l) => l.name), ["rush", "a", "b"]);
  assert.deepEqual(g.lanes[0].chips.map((x) => [x.col, x.place, x.id]), [[1, 1, 10], [3, 4, 12]]);
  assert.deepEqual(g.lanes.map((l) => l.more), [0, 0, 0]);
});

test("more than 12 places: the first 12, then + n more per lane", () => {
  const tickets = Array.from({ length: 12 }, (_, i) => t(100 + i, i % 2 ? "q_a" : "q_b", i + 1, i + 1));
  const [g] = lanesOf({ queues: [q("q_a"), q("q_b")], tickets, counts: [c("q_a", 20), c("q_b", 6)], bridges: one });
  assert.equal(g.columns.length, 12);
  assert.deepEqual(g.lanes.map((l) => [l.name, l.chips.length, l.more]), [["a", 6, 14], ["b", 6, 0]]);
  // a rank past the places is never drawn, whatever the caller sends
  const [h] = lanesOf({ queues: [q("q_a")], tickets: [t(1, "q_a", 13, 13)], counts: [c("q_a", 1)], bridges: one });
  assert.deepEqual([h.columns, h.lanes[0].chips, h.lanes[0].more], [[], [], 1]);
});

test("a queue that cannot start says why, in the Bridge's words when given; nothing ready says so", () => {
  const [g] = lanesOf({
    queues: [
      q("q_paused", { paused: true, ready: 3 }),
      q("q_full", { maxRunning: 2, running: 2, ready: 4 }),
      q("q_after", { ready: 2 }),
      q("q_empty", { ready: 0, held: 5 }),
      q("q_ok", { ready: 1, running: 1 }),
    ],
    tickets: [t(1, "q_ok", 1, 1)],
    counts: [
      c("q_paused", 3, { inLine: false, code: "paused", reason: "paused: queue paused until resumed" }),
      c("q_full", 4, { inLine: false, code: "cap" }),
      c("q_after", 2, { inLine: false, code: "after", reason: "waits for #4" }),
      c("q_ok", 1),
    ],
    bridges: one,
  });
  const by = Object.fromEntries([...g.lanes, ...(g.waiting?.lanes ?? [])].map((l) => [l.name, l]));
  assert.deepEqual([by.paused.status, by.paused.why], ["paused", "paused: queue paused until resumed"]);
  assert.deepEqual([by.full.status, by.full.why], ["at limit", "queue full is at its limit of 2"]);
  assert.deepEqual([by.after.status, by.after.why], ["waiting", "2 ready, all waiting: 2 for another ticket"]);
  assert.deepEqual([by.empty.status, by.empty.nothingReady, by.empty.held, by.empty.why], ["idle", true, 5, null]);
  assert.deepEqual([by.ok.status, by.ok.why, by.ok.chips.length], ["running", null, 1]);
});

test("a planned ticket of a queue deleted since the plan, or of no queue, gets a lane of its own, last", () => {
  const [g] = lanesOf({
    queues: [q("q_a"), q("q_gone", { name: "nightly", deletedAt: "2026-12-20T00:00:00Z" })],
    tickets: [t(1, "q_gone", 1, 1), t(2, "q_a", 2, 2), t(3, null, 3, 3), t(4, "q_unknown", 4, 4)],
    counts: [c("q_a", 1), c("q_gone", 1), c(null, 1), c("q_unknown", 1)],
    bridges: one,
  });
  assert.deepEqual(g.lanes.map((l) => [l.name, l.status, l.id]), [["a", "ready", "q_a"], ["nightly", "deleted", null], ["q_unknown", "unknown", null], ["no queue", "unknown", null]]);
  assert.deepEqual(g.lanes[1].chips.map((x) => x.id), [1]);
});

test("a closed queue has no lane; a ticket planned before it closed keeps one, last", () => {
  const closed = q("q_gone", { name: "nightly", closedAt: "2026-12-20T00:00:00Z" });
  assert.deepEqual(lanesOf({ queues: [q("q_a"), closed], tickets: [], counts: [], bridges: one })[0].lanes.map((l) => l.name), ["a"]);
  const [g] = lanesOf({ queues: [q("q_a"), closed], tickets: [t(1, "q_gone", 1, 1)], counts: [c("q_gone", 1)], bridges: one });
  assert.deepEqual(g.lanes.map((l) => [l.name, l.status]), [["a", "ready"], ["nightly", "closed"]]);
});

test("one queue, ten queues, several Bridges each whole", () => {
  assert.equal(lanesOf({ queues: [q("q_only")], tickets: [], counts: [], bridges: one })[0].lanes.length, 1);
  const ten = Array.from({ length: 10 }, (_, i) => q(`q_${String.fromCharCode(106 - i)}`));
  assert.deepEqual(lanesOf({ queues: ten, tickets: [], counts: [], bridges: one })[0].lanes.map((l) => l.name), ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]);
  const groups = lanesOf({
    queues: [q("q_a"), q("q_a", { bridgeId: "b2" })],
    tickets: [t(1, "q_a", 1, 1), t(1, "q_a", 1, 1, "b2"), t(2, "q_a", 2, 2, "b2")],
    counts: [c("q_a", 1), c("q_a", 2, { bridgeId: "b2" })],
    bridges: [{ id: B, name: "Main" }, { id: "b2", name: "Lab" }],
  });
  assert.deepEqual(groups.map((g) => [g.bridge, g.columns, g.lanes[0].chips.map((x) => x.id)]), [["Main", [1], [1]], ["Lab", [1, 2], [1, 2]]]);
});

test("queues decide nothing while only the queues torca made, all alike, are there", () => {
  const made = [q("q_default", { route: "default", isDefault: true }), q("q_gpu", { route: "gpu" })];
  assert.equal(decidesNothing(made), true);
  assert.equal(decidesNothing([...made, q("q_new")]), false, "a queue a person made");
  assert.equal(decidesNothing([made[0], { ...made[1], weight: 2 }]), false);
  assert.equal(decidesNothing([made[0], { ...made[1], maxRunning: 3 }]), false);
  assert.equal(decidesNothing([made[0], { ...made[1], priority: "high" }]), false);
  assert.equal(decidesNothing([]), false);
  assert.equal(lanesOf({ queues: made, tickets: [], counts: [], bridges: one })[0].decidesNothing, true);
});

test("a queue of each kind lands where it belongs; held line sums and counts; most recently changed first", () => {
  const queues = [
    q("q_run", { running: 1, ready: 0 }),
    q("q_ready", { ready: 2 }),
    q("q_paused", { paused: true, ready: 0 }),
    q("q_old", { ready: 0, held: 3, changedAt: "2026-12-01T10:00:00Z" }),
    q("q_new", { ready: 0, held: 4, changedAt: "2026-12-20T10:00:00Z" }),
    q("q_none", { ready: 0 }),
    q("q_placed", { ready: 0 }),
    q("q_closed", { ready: 0, held: 9, closedAt: "2026-12-02T00:00:00Z" }),
  ];
  const [g] = lanesOf({ queues, tickets: [t(1, "q_placed", 1, 1)], counts: [c("q_placed", 1)], bridges: one });
  assert.deepEqual(g.lanes.map((l) => l.name).sort(), ["paused", "placed", "ready", "run"]);
  assert.equal(g.waiting?.queues, 2);
  assert.equal(g.waiting?.held, 7);
  assert.deepEqual(g.waiting?.lanes.map((l) => l.name), ["new", "old"]);
  assert.ok(![...g.lanes, ...(g.waiting?.lanes ?? [])].some((l) => l.name === "none"), "an empty queue is not on the card");
});

test("nothing running or ready: no lane, no line; two Bridges are never mixed", () => {
  const groups = lanesOf({
    queues: [q("q_a", { ready: 0 }), q("q_h", { ready: 0, held: 2, bridgeId: "b2" })],
    tickets: [], counts: [], bridges: [{ id: B, name: "One" }, { id: "b2", name: "Two" }],
  });
  assert.deepEqual(groups.map((g) => [g.bridgeId, g.lanes.length, g.waiting?.queues ?? 0, g.waiting?.held ?? 0]), [[B, 0, 0, 0], ["b2", 0, 1, 2]]);
});

const none = (queue: string, codes: [string | null, number][], more: Partial<LaneQueue> = {}) => ({
  queues: [q(queue, { ready: codes.reduce((n, x) => n + x[1], 0), ...more })],
  tickets: [] as LaneTicket[],
  counts: codes.map(([code, n]) => c(queue, n, { inLine: false, code })),
  bridges: one,
});

test("nothing placed: the reason is the counts per code, most frequent first, also while something runs", () => {
  const mix: [string | null, number][] = [["overlap", 2], ["after", 15]];
  const [idle] = lanesOf(none("q_a", mix));
  assert.deepEqual([idle.lanes[0].status, idle.lanes[0].why, idle.lanes[0].nothingCanStart], ["waiting", "17 ready, all waiting: 15 for another ticket, 2 for the same files", true]);
  const [busy] = lanesOf(none("q_a", mix, { running: 3 }));
  assert.deepEqual([busy.lanes[0].status, busy.lanes[0].why], ["running", "17 ready, all waiting: 15 for another ticket, 2 for the same files"]);
  const [only] = lanesOf(none("q_a", [["after", 4]]));
  assert.equal(only.lanes[0].why, "4 ready, all waiting: 4 for another ticket");
});

test("at most two reasons, then 'and n more'; the whole list on hover; unknown and missing codes are 'for another reason'", () => {
  const w = waitingWhy([{ code: "after", n: 9 }, { code: "overlap", n: 5 }, { code: "full", n: 2 }, { code: "cap", n: 1 }]);
  assert.equal(w?.short, "17 ready, all waiting: 9 for another ticket, 5 for the same files and 3 more");
  assert.equal(w?.full, "17 ready, all waiting: 9 for another ticket, 5 for the same files, 2 for a free slot, 1 for a running limit");
  const odd = waitingWhy([{ code: "brand_new", n: 2 }, { code: null, n: 1 }, { code: "other", n: 1 }, { code: "toString", n: 1 }]);
  assert.equal(odd?.short, "5 ready, all waiting: 5 for another reason");
  assert.equal(waitingWhy([]), null);
});

test("tickets in line after the shown places: no reason, 'more'; no plan: no reason", () => {
  const [g] = lanesOf({ queues: [q("q_a", { ready: 3 })], tickets: [t(1, "q_a", 13, 13)], counts: [c("q_a", 1), c("q_a", 2, { inLine: false, code: "after" })], bridges: one });
  assert.deepEqual([g.lanes[0].why, g.lanes[0].more, g.lanes[0].chips.length], [null, 1, 0]);
  const [h] = lanesOf({ ...none("q_a", [[null, 3]]), planKnown: false });
  assert.deepEqual([h.lanes[0].why, h.lanes[0].nothingCanStart], [null, false]);
});

test("paused and at limit come first and stay as they are, whatever the counts say", () => {
  const [p] = lanesOf(none("q_a", [["after", 3]], { paused: true }));
  assert.deepEqual([p.lanes[0].status, p.lanes[0].why], ["paused", "paused: queue a"]);
  const [l] = lanesOf(none("q_a", [["after", 3]], { maxRunning: 2, running: 2 }));
  assert.deepEqual([l.lanes[0].status, l.lanes[0].why], ["at limit", "queue a is at its limit of 2"]);
});

test("tickets that wait for a machine: in their queue's lane, the running count stays the Bridge's, the word is 'waiting' while none runs", () => {
  const w = (id: number, queue: string | null) => ({ bridgeId: B, id, title: `W${id}`, queue });
  const [g] = lanesOf({ queues: [q("q_a", { running: 2, ready: 0 }), q("q_b", { running: 3, ready: 0 })], tickets: [], counts: [], waiting: [w(7, "q_a"), w(8, "q_a"), w(9, "q_b"), w(10, "q_gone")], bridges: one });
  const by = Object.fromEntries(g.lanes.map((l) => [l.key, l]));
  assert.deepEqual(by[`${B}/q_a`].machineWait.map((x) => x.id), [7, 8]);
  assert.deepEqual([by[`${B}/q_a`].status, by[`${B}/q_a`].running], ["waiting", 2]);
  assert.deepEqual([by[`${B}/q_b`].status, by[`${B}/q_b`].running], ["running", 3]);
  assert.deepEqual(by[`${B}/q_gone`].machineWait.map((x) => x.id), [10]);
});

test("needs attention: after paused and at limit; a queue with only blocked tickets has a full lane and keeps its order", () => {
  const [g] = lanesOf({
    queues: [
      q("q_a", { ready: 0, running: 0, held: 0, blocked: 3, stuck: 2, needsAttention: true }),
      q("q_hi", { priority: "high", ready: 1, running: 1 }),
      q("q_p", { paused: true, ready: 0, blocked: 1, needsAttention: true }),
      q("q_lim", { maxRunning: 1, running: 1, ready: 2, blocked: 1, needsAttention: true }),
      q("q_old", { ready: 0, held: 0 }),
    ],
    tickets: [],
    counts: [],
    bridges: one,
  });
  const by = Object.fromEntries(g.lanes.map((l) => [l.name, l]));
  assert.deepEqual(g.lanes.map((l) => l.name), ["hi", "a", "lim", "p"], "by priority, then name: no jump to the top; a queue with nothing at all has no lane");
  assert.equal(by.a.status, "needs attention");
  assert.equal(by.a.attention, "3 blocked · 2 stuck behind them");
  assert.equal(by.p.status, "paused");
  assert.equal(by.lim.status, "at limit");
  assert.equal(by.hi.attention, null);
});

test("needs attention keeps what else the lane says about waiting; a queue that does not need it says nothing of the kind", () => {
  const [g] = lanesOf({
    queues: [q("q_a", { ready: 2, blocked: 1, stuck: 2, needsAttention: true }), q("q_b", { ready: 2, blocked: 0, stuck: 0, needsAttention: false })],
    tickets: [],
    counts: [c("q_a", 2, { inLine: false, code: "after" }), c("q_b", 2, { inLine: false, code: "after" })],
    bridges: one,
  });
  const [a, b] = g.lanes;
  assert.deepEqual([a.status, a.attention, a.why?.startsWith("2 ready, all waiting")], ["needs attention", "1 blocked · 2 stuck behind them", true]);
  assert.deepEqual([b.status, b.attention], ["waiting", null]);
});

test("the default queue is a row like any other, and only while it has unfinished tickets", () => {
  const [g] = lanesOf({
    queues: [q("q_def", { isDefault: true, paused: true, ready: 0 }), q("q_def2", { isDefault: true, ready: 1 })],
    tickets: [],
    counts: [],
    bridges: one,
  });
  assert.deepEqual(g.lanes.map((l) => l.name), ["def2"]);
});
