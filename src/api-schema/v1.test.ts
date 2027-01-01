/** App API v1: every fixture fits its schema exactly. Run with `npm run test:api`. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { Budget, ENDPOINTS, ErrorBody, Pause } from "./v1.ts";

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), "utf8"));

for (const [name, { path, schema }] of Object.entries(ENDPOINTS)) {
  test(`${path} fixture fits its schema`, () => {
    const raw = fixture(name);
    const parsed = schema.safeParse(raw);
    assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3), null, 2));
    // Parsing strips unknown keys: equal means the fixture has no field the schema does not name.
    assert.deepEqual(parsed.data, raw);
  });

  test(`${path} fixture has as_of`, () => {
    const raw = fixture(name) as { as_of?: unknown };
    assert.ok("as_of" in raw);
  });

  test(`${path} fixture names no host and no email`, () => {
    const text = JSON.stringify(fixture(name));
    for (const m of text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*/g) ?? []) assert.equal(m, "someone@example.com");
    for (const host of text.match(/"host":"[^"]*"/g) ?? []) assert.match(host, /^"host":"worker-\d+"$/);
    // a host object starts with name and status (a Bridge has the same start, and a Bridge name is not a host name)
    if (name !== "bridges") for (const host of text.match(/"name":"[^"]*","status"/g) ?? []) assert.match(host, /^"name":"worker-\d+","status"$/);
  });
}

// The copy has no budgets or pauses yet; check those shapes against torca's documented JSON.
test("budget and pause shapes", () => {
  Budget.parse({
    scope: "project web", window: "month", jobs: 12, max_jobs: null, usd: 41.5, max_usd: 50, window_start: "2026-12-01T00:00:00+00:00",
    window_end: "2027-01-01T00:00:00+00:00", reached: false, resumes_at: null,
  });
  const p = Pause.parse({ scope: "route torca", reason: "maintenance", since: "2026-12-17T09:40:00Z", until: null, by: "Bridge" });
  assert.equal(p.by, "Bridge", "unknown pause fields pass through");
});

test("error body", () => {
  ErrorBody.parse({ error: { code: "not_found", message: "No ticket #1 in the copy." } });
  assert.equal(ErrorBody.safeParse({ error: { code: "teapot", message: "" } }).success, false);
});

test("times must be ISO 8601", () => {
  assert.equal(Budget.safeParse({ ...Budget.parse({
    scope: "s", window: "day", jobs: 0, max_jobs: 1, usd: 0, max_usd: 1, window_start: "2026-12-17T00:00:00Z", window_end: "2026-12-18T00:00:00Z",
    reached: false, resumes_at: null }), window_start: "yesterday" }).success, false);
});

test("a ticket has source, group and release; the counts of a set cannot be negative", async () => {
  const { Ticket, TicketSet } = await import("./v1.ts");
  const t = fixture("ticket") as { ticket: Record<string, unknown> };
  assert.equal(Ticket.safeParse(t.ticket).success, true);
  for (const k of ["source", "group", "release"]) assert.equal(Ticket.safeParse({ ...t.ticket, [k]: undefined }).success, false, `${k} is never left out`);
  assert.equal(Ticket.safeParse({ ...t.ticket, source: { system: "x" } }).success, false, "source has all seven parts, null when empty");
  const g = (fixture("groups") as { groups: Record<string, unknown>[] }).groups[0];
  assert.equal(TicketSet.safeParse(g).success, true);
  assert.equal(TicketSet.safeParse({ ...g, done: -1 }).success, false);
  assert.equal(TicketSet.safeParse({ ...g, kind: "epic" }).success, false);
});
