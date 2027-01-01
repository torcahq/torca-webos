/**
 * Ticket text (body and agent summary) against a real Postgres: `TEST_DATABASE_URL` (a throwaway database; its public
 * schema is dropped and rebuilt). Ingest goes through handle() with the pool of the role torca_ingest; reads go
 * through the same functions the screens and the API use (src/db/sets.ts) with the pool of the role torca_app.
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read answers and rows as loose JSON */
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
import { digestShown, readTicketText } from "../../src/db/ticket-text.ts";
import { workspace } from "../../src/db/workspace.ts";
import { handle } from "../../src/ingest/handle.ts";
import type { Call } from "../../src/ingest/protocol.ts";
import { createToken } from "../../src/server/tokens.ts";

const { bridges, workspaces, DEFAULT_WORKSPACE_ID } = schema;

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const URL_ = process.env.TEST_DATABASE_URL;
if (!URL_) throw new Error("TEST_DATABASE_URL is not set (a throwaway Postgres database; see PR_DESCRIPTION.md)");
process.env.TOKEN_HMAC_KEY ??= "torca_hk_" + "k".repeat(43);

const pools: pg.Pool[] = [];
const open = (url: string) => {
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  pools.push(pool);
  return drizzle(pool, { schema });
};
const owner = open(URL_);
let app: ReturnType<typeof open>;
let ingest: ReturnType<typeof open>;

const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));
const NOW = new Date("2026-12-16T10:00:05Z");
const AS_OF = "2026-12-16T10:00:00Z";

async function call(c: Call, token: string, body: unknown) {
  const req = new Request(`http://localhost/connect/v1/${c}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const res = await handle(c, req, { db: ingest, now: () => NOW, log: () => {} });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

let n = 0;
/** A Bridge of the default workspace that has said hello. */
async function newBridge(name: string, share?: string[]) {
  const [b] = await app.insert(bridges).values({ orgId: DEFAULT_WORKSPACE_ID, name }).returning({ id: bridges.id });
  const t = await createToken(app, { orgId: DEFAULT_WORKSPACE_ID, bridgeId: b.id, now: new Date(NOW.getTime() - 60_000) });
  const epoch = `epoch-${++n}`;
  const instance_id = `ci-${n}`;
  const h = await call("hello", t.token, { ...golden("hello"), epoch, instance_id, ...(share ? { policy: { ...golden("hello").policy, share } } : {}) });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { bridgeId: b.id, token: t.token, epoch, instance_id };
}

/** One sync of tickets and their text records (everything else of the golden call removed). */
async function send(b: Awaited<ReturnType<typeof newBridge>>, tickets: { id: number; text?: { body?: string; summary_md?: string | null } }[], rev = "r1") {
  const records = tickets.flatMap((t) => [
    { kind: "ticket", key: String(t.id), rev: `${rev}-${t.id}`, as_of: AS_OF, data: { id: t.id, project: "web", state: "ready" } },
    ...(t.text ? [{ kind: "ticket_text", key: String(t.id), rev: `${rev}-t${t.id}`, as_of: AS_OF, data: { ticket_id: t.id, digest: `d-${t.id}-${rev}`, ...t.text } }] : []),
  ]);
  const s = await call("sync", b.token, { ...golden("sync"), epoch: b.epoch, instance_id: b.instance_id, records, removed: [], events: [], results: [] });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  return s.body;
}

const ws = () => workspace(DEFAULT_WORKSPACE_ID, app);

before(async () => {
  await owner.execute(sql.raw("DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public;"));
  await migrate(owner, { migrationsFolder: join(root, "db", "migrations") });
  app = open(URL_);
  ingest = open(URL_);
});

after(async () => {
  await Promise.all(pools.map((p) => p.end()));
});


const read = (bridgeId: string, id: number, w = ws()) => readTicketText(w, { id, bridgeId });

test("a ticket's text is read for that ticket, on its own Bridge only", async () => {
  const a = await newBridge("Text A");
  const c = await newBridge("Text B");
  // the same ticket ids on two Bridges of one workspace
  await send(a, [{ id: 1, text: { body: "Body of A1", summary_md: "Summary of A1" } }, { id: 2, text: { body: "Body of A2" } }, { id: 3 }]);
  await send(c, [{ id: 1, text: { body: "Body of B1" } }, { id: 2 }]);
  assert.deepEqual(await read(a.bridgeId, 1), { shared: true, body: "Body of A1", summary: "Summary of A1", digest: "d-1-r1" });
  assert.deepEqual(await read(a.bridgeId, 2), { shared: true, body: "Body of A2", summary: null, digest: "d-2-r1" }, "no summary sent");
  assert.deepEqual(await read(a.bridgeId, 3), { shared: true, body: null, summary: null, digest: null }, "text not sent");
  assert.deepEqual(await read(c.bridgeId, 1), { shared: true, body: "Body of B1", summary: null, digest: "d-1-r1" }, "never A's text for B's ticket 1");
  assert.deepEqual(await read(c.bridgeId, 2), { shared: true, body: null, summary: null, digest: null }, "A's #2 text is not B's #2");
});

test("an empty body is an empty description, a blank summary is none", async () => {
  const b = await newBridge("Text empty");
  await send(b, [{ id: 1, text: { summary_md: "  \n " } }]);
  assert.deepEqual(await read(b.bridgeId, 1), { shared: true, body: "", summary: null, digest: "d-1-r1" });
});

test("another workspace never reads the text, even with the Bridge id and ticket id", async () => {
  const a = await newBridge("Text tenant");
  await send(a, [{ id: 7, text: { body: "private body", summary_md: "private summary" } }]);
  await owner.insert(workspaces).values({ id: "other-text", name: "Other" });
  const other = workspace("other-text", app);
  assert.deepEqual(await read(a.bridgeId, 7, other), { shared: true, body: null, summary: null, digest: null });
  assert.equal((await read(a.bridgeId, 7)).body, "private body");
  // a foreign Bridge's own record with the same key is read only through its own workspace
  const [fb] = await owner.insert(bridges).values({ orgId: "other-text", name: "Foreign" }).returning({ id: bridges.id });
  await owner.execute(sql`insert into records (org_id, bridge_id, kind, key, rev, as_of, data, seen_at) values ('other-text', ${fb.id}, 'ticket_text', '7', 'r', ${NOW}, ${JSON.stringify({ ticket_id: 7, body: "foreign body", digest: "x" })}::jsonb, ${NOW})`);
  assert.equal((await read(fb.id, 7, other)).body, "foreign body");
  assert.equal((await read(fb.id, 7)).body, null, "this workspace cannot read the foreign Bridge's record");
});

test("a Bridge that does not share tickets shows no text, even from an older copy", async () => {
  const b = await newBridge("Text unshared");
  await send(b, [{ id: 1, text: { body: "was shared once", summary_md: "so was this" } }]);
  assert.equal((await read(b.bridgeId, 1)).body, "was shared once");
  // the Bridge says hello again, now sharing logs only
  const h = await call("hello", b.token, { ...golden("hello"), epoch: b.epoch, instance_id: b.instance_id, policy: { ...golden("hello").policy, share: ["logs"] } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.deepEqual(await read(b.bridgeId, 1), { shared: false, body: null, summary: null, digest: null });
  const other = await newBridge("Text shares tickets", ["tickets"]);
  await send(other, [{ id: 1, text: { body: "shared" } }]);
  assert.equal((await read(other.bridgeId, 1)).body, "shared");
});

test("an approval carries the digest of the title and text on the page, never of a newer one", () => {
  const text = { shared: true, body: "b", summary: null, digest: "d1" };
  assert.equal(digestShown("T", text, { title: "T", digest: "d1" }), "d1");
  assert.equal(digestShown("T", text, { title: "T", digest: "d2" }), null, "the text changed after it was read");
  assert.equal(digestShown("Old", { ...text, digest: "d2" }, { title: "T", digest: "d2" }), null, "the title changed after it was read");
  assert.equal(digestShown("T", { ...text, body: null, digest: null }, { title: "T", digest: "d1" }), null, "shared, but its text has not come");
  assert.equal(digestShown("T", { shared: false, body: null, summary: null, digest: null }, { title: "T", digest: "d1" }), null, "no text is shared: nothing was shown");
  assert.equal(digestShown("T", text, null), null);
});

test("the detail answer fits the v1 contract, with and without text", async () => {
  const { TicketDetail } = await import("../../src/api-schema/v1.ts");
  const { readFileSync: rf } = await import("node:fs");
  const fixture = JSON.parse(rf(join(root, "src", "fixtures", "ticket.json"), "utf8"));
  assert.equal(TicketDetail.safeParse(fixture).success, true);
  assert.equal(TicketDetail.safeParse({ ...fixture, text_shared: false, body: null, summary_md: null }).success, true);
  assert.equal(TicketDetail.safeParse({ ...fixture, body: undefined }).success, false, "body is never left out");
});
