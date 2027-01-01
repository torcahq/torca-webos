import assert from "node:assert/strict";
import { test } from "node:test";

import { atLimit, budgetOf, pauseOf, queueStates, routeLineOf, scopeNames, unclaimedRoutes, type BudgetLike } from "./queue-limits.ts";

const q = { id: "q_a", name: "fast-lane", route: "acme", paused: false, running: 1, maxRunning: 3, deletedAt: null, isDefault: false };
const budget = (o: Partial<BudgetLike> = {}): BudgetLike => ({ scope: "queue:fast-lane", window: "day", jobs: 4, max_jobs: 10, usd: 5.2, max_usd: 5, reached: true, resumes_at: null, ...o });

test("a scope names a queue by name or id, any case; other scopes name none", () => {
  assert.ok(scopeNames("queue:fast-lane", q));
  assert.ok(scopeNames("Queue:Q_A", q));
  assert.ok(!scopeNames("host:fast-lane", q));
  assert.ok(!scopeNames(undefined, q));
  assert.ok(!scopeNames("queue:other", q));
});

test("a queue at its limit, and one without a limit", () => {
  assert.ok(atLimit({ running: 3, maxRunning: 3 }));
  assert.ok(!atLimit({ running: 2, maxRunning: 3 }));
  assert.ok(!atLimit({ running: 9, maxRunning: null }));
});

test("over its budget: the reached one wins, the text says both numbers", () => {
  const b = budgetOf(q, [budget({ reached: false, usd: 1 }), budget()]);
  assert.equal(b?.reached, true);
  assert.equal(b?.text, "$5.20 of $5.00 · 10 jobs · day".replace("10 jobs", "4 of 10 jobs"));
  assert.equal(budgetOf(q, [budget({ scope: "project:web" })]), null);
});

test("paused by its own flag or by a pause that names it", () => {
  assert.ok(queueStates({ ...q, paused: true }, null, null).paused);
  assert.ok(queueStates(q, null, pauseOf(q, [{ scope: "queue:fast-lane", reason: "release freeze" }])).paused);
  assert.ok(!queueStates(q, null, pauseOf(q, [{ scope: "host:w1" }])).paused);
});

test("closed and default queues", () => {
  const s = queueStates({ ...q, deletedAt: "2026-12-20T00:00:00Z", isDefault: true }, null, null);
  assert.ok(s.closed && s.isDefault && !s.paused && !s.overBudget);
});

test("a route with runs not started is a line under its queue; one nobody claims keeps its own", () => {
  const routes = [{ route: "acme", unstarted: 2, seenAt: null }, { route: "torca", unstarted: 0, seenAt: null }, { route: "lone", unstarted: 1, seenAt: null }];
  assert.equal(routeLineOf(q, routes)?.unstarted, 2);
  assert.equal(routeLineOf({ route: "torca" }, routes), null);
  assert.equal(routeLineOf({ route: null }, routes), null);
  assert.deepEqual(unclaimedRoutes([q], routes).map((r) => r.route), ["lone"]);
});

test("a pause that has run out does not pause the queue", () => {
  const q = { id: "q_1", name: "fast" };
  assert.equal(pauseOf(q, [{ scope: "queue:fast", active: false }]), null);
  assert.deepEqual(pauseOf(q, [{ scope: "queue:fast", active: false }, { scope: "queue:fast", active: true }]), { scope: "queue:fast", active: true });
});

import { attentionLine, blockedHref, countOrDash, statusWord } from "./queue-limits.ts";

const sq = (more: Partial<Parameters<typeof statusWord>[0]> = {}) => ({ paused: false, running: 0, ready: 0, maxRunning: null, ...more });

test("status word: paused, at limit, needs attention, then today's, in this order", () => {
  const all = { paused: true, ready: 2, running: 2, maxRunning: 2, needsAttention: true };
  assert.equal(statusWord(sq(all)), "paused");
  assert.equal(statusWord(sq({ ...all, paused: false })), "at limit");
  assert.equal(statusWord(sq({ ...all, paused: false, ready: 0 })), "needs attention", "at its limit with nothing ready waits for nothing");
  assert.equal(statusWord(sq({ ...all, paused: false, maxRunning: null })), "needs attention");
  assert.equal(statusWord(sq({ pause: {}, needsAttention: true })), "paused", "a pause that names the queue");
  assert.deepEqual([sq({ running: 1 }), sq({ ready: 1 }), sq()].map(statusWord), ["running", "ready", "idle"]);
  assert.equal(statusWord(sq({ closedAt: "2026-12-01T00:00:00Z", needsAttention: true })), "closed");
  assert.equal(statusWord(sq({ needsAttention: undefined, running: 3 })), "running", "an older Bridge: no flag, today's word");
});

test("the reason line, the link and the dash", () => {
  assert.equal(attentionLine({ blocked: 3, stuck: 2 }), "3 blocked · 2 stuck behind them");
  assert.equal(attentionLine({ blocked: 1, stuck: 0 }), "1 blocked");
  assert.equal(attentionLine({ blocked: 0, stuck: 2 }), "2 stuck");
  assert.equal(attentionLine({ blocked: null, stuck: null }), null);
  assert.equal(blockedHref({ name: "white-snow" }), "/tickets?state=blocked&queue=white-snow");
  assert.deepEqual([null, undefined, 0, 4].map(countOrDash), ["—", "—", "0", "4"]);
});
