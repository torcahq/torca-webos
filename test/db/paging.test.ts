/**
 * Keyset paging against a real Postgres (`TEST_DATABASE_URL`, a throwaway database: its public schema is dropped and
 * rebuilt). Reads go through the same functions the screens and the API use (src/db/lists.ts, src/db/sets.ts) with
 * the pool of the role torca_app. Data: scripts/seed-paging.ts, made up.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read rows as loose JSON */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { seed } from "./seed-paging.ts";
import { setJson } from "../../src/api-schema/set-json.ts";
import { GroupList, TicketList } from "../../src/api-schema/v1.ts";
import { eventPage, runPage, ticketCounts, ticketPage, usText, type TicketQuery } from "../../src/db/lists.ts";
import { BadCursor, cleanSearch, COUNT_CAP, decodeCursor, encodeCursor, likeEscape, PAGE_MAX } from "../../src/db/paging.ts";
import * as schema from "../../src/db/schema.ts";
import { setRows } from "../../src/db/sets.ts";
import { workspace, type Workspace } from "../../src/db/workspace.ts";

const { events, tickets, DEFAULT_WORKSPACE_ID } = schema;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
const N = 2500;
/** The made-up data is older than the test run, so "changed now" moves a ticket to the top. */
const BASE = "2026-11-01T12:00:00Z";
const ws = (): Workspace => workspace(DEFAULT_WORKSPACE_ID, app);
const other = (): Workspace => workspace("other", app);
let bridgeIds: string[] = [];
let otherIds: string[] = [];

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  bridgeIds = await seed(owner as any, { org: DEFAULT_WORKSPACE_ID, tickets: N, groups: 700, events: 3000, runs: 600, base: BASE });
  // another workspace with the same ids, times, titles and keys: none of it may ever show in the default workspace
  otherIds = await seed(owner as any, { org: "other", tickets: 300, groups: 40, events: 300, runs: 50, base: BASE });
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

const key = (t: { bridgeId: string; id: number }) => `${t.bridgeId}:${t.id}`;

/** Every page from the first, following next; and back again following prev from the last. */
async function walk(q: TicketQuery, w: Workspace = ws(), limit = PAGE_MAX) {
  const pages: Awaited<ReturnType<typeof ticketPage>>[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 1000; i++) {
    const p = await ticketPage(w, { ...q, cursor, limit });
    pages.push(p);
    if (!p.next) break;
    cursor = p.next;
  }
  return pages;
}

/** The whole list in the order the pages promise, read in one go (what paging must add up to). */
async function all(q: TicketQuery, w: Workspace = ws()) {
  const rows = await w.db
    .select({ bridgeId: tickets.bridgeId, id: tickets.id })
    .from(tickets)
    .where(and(eq(tickets.orgId, w.id), q.state ? eq(tickets.state, q.state) : undefined, q.project ? eq(tickets.project, q.project) : undefined, q.filter?.group ? eq(tickets.group, q.filter.group) : undefined))
    .orderBy(sql`updated_at desc, bridge_id desc, id desc`);
  return rows.map(key);
}

/* ---------- cursors ---------- */

test("a cursor is opaque, checked, and a bad one is refused", () => {
  const c = encodeCursor({ list: "tickets", dir: "after", key: ["2026-12-18T11:59:00.000123Z", bridgeIds[0], 12], since: "2026-12-18T12:00:00.000Z" });
  assert.match(c, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeCursor(c, "tickets", ["timestamptz", "uuid", "int"])?.key, ["2026-12-18T11:59:00.000123Z", bridgeIds[0], 12]);
  assert.equal(decodeCursor("", "tickets", ["timestamptz", "uuid", "int"]), undefined, "no cursor = page 1");
  const bad = [
    "not a cursor!",
    "eyJ9", // not JSON
    Buffer.from(JSON.stringify({ l: "runs", d: "a", k: ["2026-12-18T11:59:00Z", bridgeIds[0], "x"] })).toString("base64url"), // another list
    Buffer.from(JSON.stringify({ l: "tickets", d: "a", k: ["yesterday", bridgeIds[0], 1] })).toString("base64url"), // not a time
    Buffer.from(JSON.stringify({ l: "tickets", d: "a", k: ["2026-12-18T11:59:00Z", "1 or 1=1", 1] })).toString("base64url"), // not a uuid
    Buffer.from(JSON.stringify({ l: "tickets", d: "a", k: ["2026-12-18T11:59:00Z", bridgeIds[0], "1); drop table tickets; --"] })).toString("base64url"),
    Buffer.from(JSON.stringify({ l: "tickets", d: "a", k: ["2026-12-18T11:59:00Z", bridgeIds[0]] })).toString("base64url"), // too short
    Buffer.from(JSON.stringify({ l: "tickets", d: "x", k: ["2026-12-18T11:59:00Z", bridgeIds[0], 1] })).toString("base64url"), // no direction
    "A".repeat(3000),
  ];
  for (const b of bad) assert.throws(() => decodeCursor(b, "tickets", ["timestamptz", "uuid", "int"]), BadCursor, b.slice(0, 40));
});

test("a bad cursor fails the read (the API turns it into a 400); it never reads a page", async () => {
  await assert.rejects(ticketPage(ws(), { cursor: "garbage!", limit: 10 }), BadCursor);
  const runsCursor = (await runPage(ws(), { limit: 2 })).next!;
  await assert.rejects(ticketPage(ws(), { cursor: runsCursor, limit: 10 }), BadCursor, "a runs cursor is not a tickets cursor");
  await assert.rejects(setRows(ws(), { kind: "group", cursor: runsCursor }), BadCursor);
  await assert.rejects(eventPage(ws(), { cursor: runsCursor, limit: 10 }), BadCursor);
});

test("search text is escaped for LIKE and cleaned", () => {
  assert.equal(likeEscape("100%_a\\b"), "100\\%\\_a\\\\b");
  assert.equal(cleanSearch("  a   b "), "a b");
  assert.equal(cleanSearch("   "), undefined);
  assert.equal(cleanSearch("x".repeat(300))!.length, 200);
});

/* ---------- tickets ---------- */

test("2,500 tickets page by 100: every ticket exactly once, in order, forward and back", async () => {
  const want = await all({});
  assert.equal(want.length, N);
  const pages = await walk({});
  assert.equal(pages.length, 25);
  const got = pages.flatMap((p) => p.rows.map(key));
  assert.equal(new Set(got).size, N, "no ticket twice");
  assert.deepEqual(got, want, "every ticket, in the list's order");
  assert.deepEqual(pages.map((p) => p.start), Array.from({ length: 25 }, (_, i) => i * 100 + 1), "1–100, 101–200, …");
  assert.equal(pages[0].prev, null);
  assert.equal(pages[24].next, null);
  // back from the last page with prev: the same pages in reverse
  let p = pages[24];
  for (let i = 23; i >= 0; i--) {
    p = await ticketPage(ws(), { cursor: p.prev!, limit: PAGE_MAX });
    assert.deepEqual(p.rows.map(key), pages[i].rows.map(key), `page ${i + 1} read backwards`);
    assert.equal(p.start, i * 100 + 1);
  }
  assert.equal(p.prev, null, "page 1 has no previous page");
});

test("one state can be left out: the page and the count per state agree", async () => {
  const all = await ticketCounts(ws(), {});
  const state = Object.keys(all)[0];
  const rest = Object.values(all).reduce((a, b) => a + b, 0) - all[state];
  let n = 0;
  let cursor: string | undefined;
  do {
    const p = await ticketPage(ws(), { notState: state, cursor, limit: PAGE_MAX });
    assert.ok(p.rows.every((r) => r.state !== state));
    n += p.rows.length;
    cursor = p.next ?? undefined;
  } while (cursor);
  assert.ok(rest > 0 && all[state] > 0);
  assert.equal(n, rest);
});

test("ties in the sort key: five tickets per time, the same ids on two Bridges, times a microsecond apart", async () => {
  const ties = await app.execute<{ n: number }>(sql`select count(*)::int as n from (select updated_at from tickets where org_id = 'default' group by 1 having count(*) > 1) x`);
  assert.ok(ties.rows[0].n > 400, "the data has many tied times");
  // forty tickets whose times differ only in microseconds inside one millisecond (a JS Date would make them equal)
  await owner.execute(sql`update tickets set updated_at = '2026-10-30T08:00:00.000100Z'::timestamptz + (id % 7) * interval '1 microsecond' where org_id = 'default' and project = 'web' and id % 61 = 1`);
  const sameMs = await app.execute<{ n: number }>(sql`select count(*)::int as n from (select date_trunc('milliseconds', updated_at) from tickets where org_id = 'default' group by 1 having count(distinct updated_at) > 1) x`);
  assert.ok(sameMs.rows[0].n > 0, "some times differ only below a millisecond");
  // pages of 7 cut through every tie: still each ticket once
  const pages = await walk({ project: "web" }, ws(), 7);
  const got = pages.flatMap((p) => p.rows.map(key));
  assert.deepEqual(got, await all({ project: "web" }));
});

test("a ticket that changes between pages is never on two pages and never silently skipped", async () => {
  const q = { state: "ready" };
  const p1 = await ticketPage(ws(), { ...q, limit: 50 });
  const p2 = await ticketPage(ws(), { ...q, cursor: p1.next!, limit: 50 });
  // one ticket from page 1 and one from further down change now
  const seen = p1.rows[3];
  const later = (await walk(q, ws(), 50)).at(-1)!.rows[0];
  await owner.update(tickets).set({ updatedAt: new Date() }).where(and(eq(tickets.bridgeId, seen.bridgeId), eq(tickets.id, seen.id)));
  await owner.update(tickets).set({ updatedAt: new Date() }).where(and(eq(tickets.bridgeId, later.bridgeId), eq(tickets.id, later.id)));
  const rest: string[] = [];
  let cursor = p2.next;
  let changed = 0;
  while (cursor) {
    const p = await ticketPage(ws(), { ...q, cursor, limit: 50 });
    rest.push(...p.rows.map(key));
    changed = Math.max(changed, p.changedSince);
    cursor = p.next;
  }
  const shown = [...p1.rows, ...p2.rows].map(key).concat(rest);
  assert.equal(new Set(shown).size, shown.length, "no ticket twice");
  assert.ok(!rest.includes(key(seen)), "an already shown ticket does not come again");
  assert.ok(!rest.includes(key(later)), "the moved ticket left the later pages…");
  assert.equal(changed, 2, "…and the later pages say that 2 tickets moved up");
  const fresh = await ticketPage(ws(), { ...q, limit: 50 });
  assert.deepEqual(fresh.rows.slice(0, 2).map(key).sort(), [key(seen), key(later)].sort(), "page 1 shows them now");
  assert.equal(fresh.changedSince, 0);
});

test("filters, search and cursor together match the same list read whole", async () => {
  // the reference order in JS, on the time with its microseconds (as text) like the database
  const rows = await app.select({ ...getTableColumns(tickets), us: usText(sql`${tickets.updatedAt}`) }).from(tickets).where(eq(tickets.orgId, DEFAULT_WORKSPACE_ID));
  const order = (a: any, b: any) => (b.us < a.us ? -1 : b.us > a.us ? 1 : 0) || (b.bridgeId < a.bridgeId ? -1 : b.bridgeId > a.bridgeId ? 1 : 0) || b.id - a.id;
  const cases: { q: TicketQuery; keep: (t: any) => boolean }[] = [
    { q: { q: "billing" }, keep: (t) => /billing/i.test(t.title) },
    { q: { q: "Fix login" }, keep: (t) => /fix/i.test(t.title) && /login/i.test(t.title) },
    { q: { q: "abc-12" }, keep: (t) => /abc-12/i.test(t.sourceKey ?? "") || /abc-12/i.test(t.title) },
    { q: { q: "#126" }, keep: (t) => t.id === 126 },
    { q: { q: "EXT-36" }, keep: (t) => /EXT-36/i.test(t.externalRef ?? "") },
    { q: { q: "100%" }, keep: (t) => t.title.includes("100%") },
    { q: { q: "%" }, keep: (t) => t.title.includes("%") || (t.sourceKey ?? "").includes("%") || (t.externalRef ?? "").includes("%") },
    { q: { q: "_" }, keep: (t) => t.title.includes("_") },
    { q: { q: "snake_case", state: "done", project: "api" }, keep: (t) => t.title.includes("snake_case") && t.state === "done" && t.project === "api" },
    { q: { q: "fix", filter: { group: "STORY-0007" } }, keep: (t) => /fix/i.test(t.title) && t.group === "STORY-0007" },
    { q: { q: "refactor", filter: { source: "acme", release: "R3", bridge: bridgeIds[1] } }, keep: (t) => /refactor/i.test(t.title) && t.sourceSystem === "acme" && t.release === "R3" && t.bridgeId === bridgeIds[1] },
    { q: { q: "nothing like this" }, keep: () => false },
  ];
  for (const c of cases) {
    const want = rows.filter(c.keep).sort(order).map(key);
    const pages = await walk(c.q, ws(), 9);
    const got = pages.flatMap((p) => p.rows.map(key));
    assert.deepEqual(got, want, JSON.stringify(c.q));
    // the counts per state cover every match, not the page
    const counts = await ticketCounts(ws(), { ...c.q, state: undefined } as any);
    const n = c.q.state ? (counts[c.q.state] ?? 0) : Object.values(counts).reduce((a, b) => a + b, 0);
    assert.equal(n, want.length, `count of ${JSON.stringify(c.q)}`);
  }
  // "%" and "_" are literal: a search for "%" is not "everything"
  assert.ok((await walk({ q: "%" })).flatMap((p) => p.rows).length < N);
});

test("another workspace never appears, with or without a cursor or search", async () => {
  const mine = new Set(bridgeIds);
  const pages = await walk({ q: "fix" });
  assert.ok(pages.flatMap((p) => p.rows).every((t) => mine.has(t.bridgeId) && t.orgId === DEFAULT_WORKSPACE_ID));
  // a cursor made in the other workspace only says where to start: it shows none of the other workspace's rows
  const theirs = await ticketPage(other(), { limit: 10 });
  const mixed = await ticketPage(ws(), { cursor: theirs.next!, limit: 100 });
  assert.ok(mixed.rows.every((t) => t.orgId === DEFAULT_WORKSPACE_ID));
  // and a hand-made cursor that names the other workspace's Bridge cannot reach its tickets either
  const forged = encodeCursor({ list: "tickets", dir: "before", key: ["2000-01-01T00:00:00Z", otherIds[0], 0] });
  const p = await ticketPage(ws(), { cursor: forged, limit: 100 });
  assert.ok(p.rows.every((t) => t.orgId === DEFAULT_WORKSPACE_ID));
  const sets = await setRows(ws(), { kind: ["group", "release"], limit: 100 });
  assert.ok(sets.rows.every((s) => mine.has(s.bridgeId)));
  const ev = await eventPage(ws(), { limit: 100 });
  assert.ok(ev.rows.every((e) => mine.has(e.bridgeId)));
  const rn = await runPage(ws(), { limit: 100 });
  assert.ok(rn.rows.every((r) => mine.has(r.bridgeId)));
  assert.equal((await ticketPage(other(), { limit: 100, q: "fix" })).rows.every((t) => otherIds.includes(t.bridgeId)), true);
});

test("an empty later page says so; a list fits the v1 contract", async () => {
  const last = (await walk({ state: "held" })).at(-1)!;
  const past = encodeCursor({ list: "tickets", dir: "after", key: ["1970-01-01T00:00:00Z", bridgeIds[0], 0] });
  const empty = await ticketPage(ws(), { state: "held", cursor: past, limit: 100 });
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.emptyLater, true);
  assert.ok(empty.prev === null && empty.next === null);
  assert.ok(last.rows.length > 0);
  const page = await ticketPage(ws(), { limit: 3 });
  const body = {
    as_of: null, project: null, state: null, group: null, release: null, source: null, source_type: null, bridge: null, q: null,
    counts: { ready: 1 }, total: 1, projects: [], tickets: [], limit: 3, more: true, next_cursor: page.next, prev_cursor: null, start: 1, matching: { count: N, exact: true }, changed_since_start: 0,
  };
  assert.equal(TicketList.safeParse(body).success, true, JSON.stringify(TicketList.safeParse(body).error?.issues));
  assert.equal(TicketList.safeParse({ ...body, next_cursor: undefined, prev_cursor: undefined, start: undefined, matching: undefined, q: undefined, changed_since_start: undefined }).success, true, "older bodies still fit");
});

/* ---------- groups and releases ---------- */

test("700 groups page in SQL: each once, counts over every ticket, search escaped", async () => {
  const whole = await app.execute<{ k: string; b: string }>(sql`select distinct grp as k, bridge_id::text as b from tickets where org_id = 'default' and grp is not null`);
  assert.ok(whole.rows.length >= 700);
  const got: string[] = [];
  let cursor: string | undefined;
  let total = 0;
  let pages = 0;
  for (;;) {
    const p = await setRows(ws(), { kind: "group", cursor, limit: 100 });
    total = p.total.n;
    got.push(...p.rows.map((r) => `${r.key}|${r.bridgeId}`));
    pages++;
    if (!p.next) break;
    cursor = p.next;
  }
  assert.equal(total, whole.rows.length, "the total counts every set, not the page");
  assert.equal(got.length, whole.rows.length);
  assert.equal(new Set(got).size, got.length, "no set twice");
  assert.equal(pages, Math.ceil(whole.rows.length / 100));
  // the counts of a set on a later page are over all of its tickets
  const somewhere = (await setRows(ws(), { kind: "group", cursor: (await setRows(ws(), { kind: "group", limit: 100 })).next!, limit: 100 })).rows[5];
  const direct = await app.execute<{ n: number }>(sql`select count(*)::int as n from tickets where org_id = 'default' and grp = ${somewhere.key} and bridge_id = ${somewhere.bridgeId} and state <> 'cancelled'`);
  assert.equal(somewhere.tickets, direct.rows[0].n);
  // search: anywhere in the key, any case; "%" and "_" literal
  const s = await setRows(ws(), { kind: "group", q: "story-000", limit: 100 });
  assert.ok(s.rows.length > 0 && s.rows.every((r) => r.key.toLowerCase().includes("story-000")));
  assert.equal((await setRows(ws(), { kind: "group", q: "%", limit: 100 })).rows.length, 0);
  assert.equal((await setRows(ws(), { kind: "group", q: "_", limit: 100 })).rows.length, 0);
  // both kinds in one list, and back with prev
  const p1 = await setRows(ws(), { kind: ["group", "release"], limit: 100 });
  const p2 = await setRows(ws(), { kind: ["group", "release"], cursor: p1.next!, limit: 100 });
  const back = await setRows(ws(), { kind: ["group", "release"], cursor: p2.prev!, limit: 100 });
  assert.deepEqual(back.rows.map((r) => `${r.kind}:${r.key}:${r.bridgeId}`), p1.rows.map((r) => `${r.kind}:${r.key}:${r.bridgeId}`));
  assert.equal(p2.start, 101);
  const body = { as_of: null, project: null, kind: null, key: null, bridge: null, q: null, groups: p2.rows.map(setJson), limit: 100, more: p2.more, next_cursor: p2.next, prev_cursor: p2.prev, start: p2.start, matching: { count: p2.total.n, exact: true } };
  assert.equal(GroupList.safeParse(body).success, true, JSON.stringify(GroupList.safeParse(body).error?.issues));
});

/* ---------- events and runs ---------- */

test("events and runs page once each, with ties, a project, one ticket", async () => {
  for (const q of [{}, { project: "api" }, { where: eq(events.ticketId, 8) }]) {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (;;) {
      const p = await eventPage(ws(), { ...q, cursor, limit: 100 });
      seen.push(...p.rows.map((e) => `${e.bridgeId}:${e.source}:${e.id}`));
      if (!p.next) break;
      cursor = p.next;
    }
    const n = await app.execute<{ n: number }>(sql`
      select count(*)::int as n from events e left join tickets t on t.bridge_id = e.bridge_id and t.id = e.ticket_id
      where e.org_id = 'default' ${"project" in q ? sql`and t.project = ${q.project}` : sql``} ${"where" in q ? sql`and e.ticket_id = 8` : sql``}`);
    assert.equal(seen.length, n.rows[0].n, JSON.stringify(Object.keys(q)));
    assert.equal(new Set(seen).size, seen.length);
  }
  const runs: string[] = [];
  let cursor: string | undefined;
  for (;;) {
    const p = await runPage(ws(), { cursor, limit: 100 });
    runs.push(...p.rows.map((r) => `${r.bridgeId}:${r.jobKey}`));
    if (!p.next) break;
    cursor = p.next;
  }
  assert.equal(runs.length, 600, "runs without a start time are paged too");
  assert.equal(new Set(runs).size, 600);
  const host = await runPage(ws(), { host: "worker-1", limit: 10 });
  assert.ok(host.rows.length === 10 && host.rows.every((r) => r.host === "worker-1"));
  assert.ok(COUNT_CAP >= 10_000);
});
