/**
 * Tags, blocked and needs attention of a queue (torca 1.10) against a real Postgres (`TEST_DATABASE_URL`, a throwaway
 * database: its public schema is dropped and rebuilt). Made-up data only.
 */
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { queueRows } from "../../src/db/queues.ts";
import * as schema from "../../src/db/schema.ts";
import { workspace } from "../../src/db/workspace.ts";
import { filterByTags, tagsInUse } from "../../src/live/queue-tags.ts";
import { hello, sync, type Owner, type RecordIn } from "../../src/ingest/store.ts";

const { bridges, workspaces } = schema;
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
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
let ingest: ReturnType<typeof open>;
const NOW = new Date("2026-12-16T10:00:30Z");
const EPOCH = "01JFX3Q5ZK0000000000000000";
const at = "2026-12-16T10:00:00Z";
let revN = 0;
const rec = (kind: string, key: string, data: Record<string, unknown>): RecordIn => ({ kind, key, rev: `r${++revN}`, as_of: at, data });
const tqueue = (id: string, name: string, more: Record<string, unknown> = {}) => rec("tqueue", id, { id, name, priority: "normal", weight: 1, share_pct: 50, projects: [], running: 0, ready: 0, held: 0, ...more });
async function newBridge(org: string, name: string): Promise<Owner> {
  await owner.insert(workspaces).values({ id: org, name: org }).onConflictDoNothing();
  const [b] = await owner.insert(bridges).values({ orgId: org, name }).returning({ id: bridges.id });
  return { orgId: org, bridgeId: b.id };
}
const say = (o: Owner) => hello(ingest as any, o, { epoch: EPOCH, instance_id: "ci_01JFX4", torca_version: "1.10.0" }, NOW); // eslint-disable-line @typescript-eslint/no-explicit-any
const push = (o: Owner, records: RecordIn[]) => sync(ingest as any, o, { epoch: EPOCH, instance_id: "ci_01JFX4", records, removed: [] }, NOW); // eslint-disable-line @typescript-eslint/no-explicit-any

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});
after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});

test("a record with and without the new fields is stored as sent: not sent stays null, never 0", async () => {
  const o = await newBridge("ws-fields", "Fields");
  await say(o);
  await push(o, [
    tqueue("q_new", "white-snow", { tags: ["billing", "nightly"], in_review: 1, blocked: 3, stuck: 2, needs_attention: true }),
    tqueue("q_zero", "red-fox", { tags: [], in_review: 0, blocked: 0, stuck: 0, needs_attention: false }),
    tqueue("q_old", "older"),
  ]);
  const rows = await queueRows(workspace("ws-fields", app as any)); // eslint-disable-line @typescript-eslint/no-explicit-any
  const by = Object.fromEntries(rows.map((r) => [r.id, [r.tags, r.inReview, r.blocked, r.stuck, r.needsAttention]]));
  assert.deepEqual(by, { q_new: [["billing", "nightly"], 1, 3, 2, true], q_zero: [[], 0, 0, 0, false], q_old: [[], null, null, null, false] });
});

test("two Bridges with a queue of the same tag are never mixed; another workspace's tags never appear", async () => {
  const a = await newBridge("ws-tags", "A");
  const b = await newBridge("ws-tags", "B");
  const x = await newBridge("ws-other-tags", "X");
  for (const o of [a, b, x]) await say(o);
  await push(a, [tqueue("q_1", "white-snow", { tags: ["billing"] }), tqueue("q_2", "red-fox", { tags: ["nightly"] })]);
  await push(b, [tqueue("q_1", "white-snow", { tags: ["billing", "partners"] })]);
  await push(x, [tqueue("q_9", "blue-owl", { tags: ["secret-project"] })]);
  const rows = await queueRows(workspace("ws-tags", app as any)); // eslint-disable-line @typescript-eslint/no-explicit-any
  const of = (bridge: Owner) => rows.filter((r) => r.bridgeId === bridge.bridgeId).map((r) => [r.id, r.tags]);
  assert.deepEqual(of(a), [["q_2", ["nightly"]], ["q_1", ["billing"]]], "by name: red-fox, white-snow");
  assert.deepEqual(of(b), [["q_1", ["billing", "partners"]]], "the same queue id and name on another Bridge keeps its own tags");
  assert.deepEqual(tagsInUse(rows), ["billing", "nightly", "partners"], "nothing of the other workspace");
  assert.deepEqual(filterByTags(rows, ["billing"]).map((r) => r.bridgeId).sort(), [a.bridgeId, b.bridgeId].sort());
  assert.deepEqual(filterByTags(rows, ["billing", "partners"]).map((r) => r.bridgeId), [b.bridgeId]);
  assert.deepEqual(filterByTags(rows, ["secret-project"]), []);
  const other = await queueRows(workspace("ws-other-tags", app as any)); // eslint-disable-line @typescript-eslint/no-explicit-any
  assert.deepEqual(tagsInUse(other), ["secret-project"]);
});
