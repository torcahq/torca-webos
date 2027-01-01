/**
 * A ticket shows its pull request's state: from the ticket and the Bridge's `result` record (landing data), read with the
 * ticket list (src/db/lists.ts) against a real Postgres (`TEST_DATABASE_URL`, a throwaway database). Made-up data only.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import * as schema from "../../src/db/schema.ts";
import { ticketPage } from "../../src/db/lists.ts";
import { workspace } from "../../src/db/workspace.ts";
import { prState } from "../../src/live/pr-state.ts";
import { hello, sync, type EventIn, type Owner, type RecordIn } from "../../src/ingest/store.ts";

const { bridges, workspaces } = schema;
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database)");
const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;
const NOW = new Date("2026-12-16T10:00:30Z");
const EPOCH = "01JFX3Q5ZK0000000000000000";
const INSTANCE = "ci_01JFX4";

async function newBridge(org: string, name: string): Promise<Owner> {
  await owner.insert(workspaces).values({ id: org, name: org }).onConflictDoNothing();
  const [b] = await owner.insert(bridges).values({ orgId: org, name }).returning({ id: bridges.id });
  const o = { orgId: org, bridgeId: b.id };
  await hello(ingest as any, o, { epoch: EPOCH, instance_id: INSTANCE, torca_version: "1.5.9" }, NOW); // eslint-disable-line @typescript-eslint/no-explicit-any
  return o;
}
const push = (o: Owner, records: RecordIn[], removed: { kind: string; key: string }[] = [], events: EventIn[] = [], now = NOW) =>
  sync(ingest as any, o, { epoch: EPOCH, instance_id: INSTANCE, records, removed, events }, now); // eslint-disable-line @typescript-eslint/no-explicit-any

let revN = 0;
const g = () => golden("sync").records as RecordIn[];
const base = (kind: string) => structuredClone(g().find((r) => r.kind === kind)!.data!);
const ws = (org: string) => workspace(org, app as any); // eslint-disable-line @typescript-eslint/no-explicit-any
const rec = (kind: string, key: string, data: Record<string, unknown>, as_of = "2026-12-16T10:00:00Z"): RecordIn => ({ kind, key, rev: `m${++revN}`, as_of, data });

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("a ticket whose pull request is open, draft, merged, closed and in conflict", async () => {
  const o = await newBridge("org-pr", "pr");
  const t = (id: number, state: string, pr: boolean) => rec("ticket", String(id), { ...base("ticket"), id, state, project: "web", pr_url: pr ? `https://example.org/acme/web/pull/${id}` : null });
  const res = (id: number, data: Record<string, unknown>) => rec("result", String(id), { ...base("result"), ticket_id: id, ...data });
  await push(o, [
    t(1, "in_review", true), res(1, { pr_state: "open", conflict_paths: [], gate_state: "waiting" }),
    t(2, "in_review", true), res(2, { pr_state: "draft", conflict_paths: [] }),
    t(3, "done", true), res(3, { pr_state: "merged" }),
    t(4, "cancelled", true), res(4, { pr_state: "closed" }),
    t(5, "in_review", true), res(5, { pr_state: "open", conflict_paths: ["src/a.py"] }),
    t(6, "in_review", true),
    t(7, "running", false),
  ]);
  const page = await ticketPage(ws("org-pr"), { limit: 50 });
  const got = Object.fromEntries(page.rows.map((r) => [r.id, prState(r, r.prResult)]));
  assert.deepEqual(got, { 1: "open", 2: "draft", 3: "merged", 4: "closed", 5: "conflict", 6: "open", 7: null });
  const inReview = await ticketPage(ws("org-pr"), { state: "in_review", limit: 50 });
  assert.deepEqual(inReview.rows.map((r) => r.id).sort(), [1, 2, 5, 6]);
});

test("the pull request's state comes from the ticket's own Bridge, never from another Bridge or workspace", async () => {
  const one = await newBridge("org-pr-two", "one");
  const two = await newBridge("org-pr-two", "two");
  const other = await newBridge("org-pr-other", "other");
  const t = () => rec("ticket", "1", { ...base("ticket"), id: 1, state: "in_review", project: "web", pr_url: "https://example.org/acme/web/pull/1" });
  const res = (pr_state: string) => rec("result", "1", { ...base("result"), ticket_id: 1, pr_state, conflict_paths: [], gate_state: "waiting" });
  await push(one, [t(), res("draft")]);
  await push(two, [t()]); // no landing data of its own
  await push(other, [t(), res("closed")]);
  const mine = await ticketPage(ws("org-pr-two"), { limit: 50 });
  const got = new Map(mine.rows.map((r) => [r.bridgeId, r.prResult?.pr_state ?? null]));
  assert.deepEqual([got.size, got.get(one.bridgeId), got.get(two.bridgeId)], [2, "draft", null]);
});
