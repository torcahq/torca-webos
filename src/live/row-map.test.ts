/** The shared rows: slot order, what a list may hide, and that a list shows the records it was given, in order (`npm run test:api`). */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { lineRow, listRow, MACHINE_SLOTS, TICKET_SLOTS, visible, type LineLike } from "./row-map.ts";

const NOW = new Date("2026-12-23T10:00:00Z");

test("a ticket row has the slots key, title, queue, repository, state, machine, run time, cost, reason (and the optional changed), in this order", () => {
  assert.deepEqual([...TICKET_SLOTS], ["key", "title", "queue", "repository", "state", "machine", "runTime", "cost", "reason", "changed"]);
});

test("a machine row has the slots name, state, slots, CPU, memory, agents, last report, in this order", () => {
  assert.deepEqual([...MACHINE_SLOTS], ["name", "state", "slots", "cpu", "memory", "torca", "agents", "lastReport"]);
});

test("hiding a slot never reorders the others", () => {
  assert.deepEqual(visible(TICKET_SLOTS, ["queue"]), ["key", "title", "repository", "state", "machine", "runTime", "cost", "reason", "changed"]);
  assert.deepEqual(visible(TICKET_SLOTS, ["cost", "key", "machine"]), ["title", "queue", "repository", "state", "runTime", "reason", "changed"]);
  assert.deepEqual(visible(MACHINE_SLOTS, ["cpu", "state"]), ["name", "slots", "memory", "torca", "agents", "lastReport"]);
  assert.deepEqual(visible(TICKET_SLOTS), [...TICKET_SLOTS]);
});

test("the Tickets list shows every ticket of its data, in its order, with the repository from `project`", () => {
  const fixture = JSON.parse(readFileSync(new URL("../fixtures/tickets.json", import.meta.url), "utf8")) as { tickets: { id: number; title: string; project: string | null; state: string; cost_usd: number | null }[] };
  assert.ok(fixture.tickets.length > 3);
  const usd = (n: number | null | undefined) => (n === null || n === undefined ? undefined : `$${n.toFixed(2)}`);
  const rows = fixture.tickets.map((t) => listRow({ id: t.id, title: t.title, project: t.project, state: t.state, costUsd: t.cost_usd }, (s) => s, usd));
  assert.deepEqual(rows.map((r) => r.id), fixture.tickets.map((t) => t.id));
  assert.deepEqual(rows.map((r) => r.repository), fixture.tickets.map((t) => t.project));
});

test("a ticket of the plan: the same records and order, and the reason slot says when or why", () => {
  const line = (id: number, o: Partial<LineLike> = {}): LineLike => ({ id, title: `t${id}`, project: "torca", queue: "main", position: id, host: "w1", startsAt: "2026-12-23T10:30:00Z", reason: null, ...o });
  const items = [line(9), line(3), line(7, { host: null, startsAt: null })];
  const next = items.map((t) => lineRow(t, NOW, "next"));
  assert.deepEqual(next.map((r) => r.id), [9, 3, 7]);
  assert.equal(next[0].reason, "starts ~30 min");
  assert.equal(next[2].reason, null);
  assert.equal(next[2].machine, null);
  const waiting = [line(1, { reason: "queue is paused" }), line(2), line(4, { position: null, startsAt: null })].map((t) => lineRow(t, NOW, "waiting"));
  assert.deepEqual(waiting.map((r) => r.reason), ["queue is paused", "in line, ~30 min", null]);
  assert.equal(waiting[0].repository, "torca");
});

test("a ticket that waits for a machine: no machine, the reason says it, in Next to start whatever the plan says", () => {
  const t: LineLike = { id: 5, title: "t5", project: "torca", queue: "main", position: null, host: "w1", startsAt: "2026-12-23T10:30:00Z", reason: "x", waitsForMachine: true };
  const r = lineRow(t, NOW, "next");
  assert.deepEqual([r.machine, r.reason, r.repository], [null, "waiting for a machine", "torca"]);
});

test("a ticket row of the list carries its pull request's state", () => {
  const usd = () => undefined;
  const base = { id: 1, title: "t", project: "web", costUsd: null };
  const row = (state: string, prUrl: string | null, prResult: Record<string, unknown> | null) => listRow({ ...base, state, prUrl, prResult }, (s) => s, usd).pr;
  const pr = "https://example.org/acme/web/pull/7";
  assert.equal(row("in_review", pr, { pr_state: "open" }), "open");
  assert.equal(row("done", pr, { pr_state: "merged" }), "merged");
  assert.equal(row("cancelled", pr, { pr_state: "closed" }), "closed");
  assert.equal(row("in_review", pr, { pr_state: "open", conflict_paths: ["a.py"] }), "conflict");
  assert.equal(row("running", null, null), null);
});
