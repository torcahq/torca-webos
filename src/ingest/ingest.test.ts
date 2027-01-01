/**
 * Unit tests of src/ingest/ and the proxy rule, no database (`npm test`). The database tests of the
 * connect API are in test/db/ingest.test.ts.
 */
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { readBody } from "./body.ts";
import { check, checkMessage, KINDS, LIMITS, Refusal } from "./protocol.ts";
import { CONNECT_PREFIX, needsLogin } from "./paths.ts";
import { runState } from "./store.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

/** The proxy's `config.matcher`, read from its source . */
function proxyMatcher(): string[] {
  const src = readFileSync(join(root, "src", "proxy.ts"), "utf8");
  const m = /matcher:\s*\[([\s\S]*?)\]\s*,?\s*\}/.exec(src);
  assert.ok(m, "matcher not found in src/proxy.ts");
  return JSON.parse(`[${m[1].trim().replace(/,$/, "")}]`);
}

test("the connector's routes and the two open pages need no login, all others do", async () => {
  // Next's own matcher logic needs this global outside the Next server
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
  const { unstable_doesMiddlewareMatch } = await import("next/experimental/testing/server.js");
  const config = { matcher: proxyMatcher() };
  const checked = (url: string) => unstable_doesMiddlewareMatch({ config, url }) && needsLogin(new URL(url, "http://x").pathname);

  for (const p of ["/connect/v1/hello", "/connect/v1/sync", "/connect/v1/bye", "/connect/v1/logs", "/connect/v1/sync?x=1"]) {
    assert.equal(unstable_doesMiddlewareMatch({ config, url: p }), false, `matcher must leave out ${p}`);
    assert.equal(needsLogin(new URL(p, "http://x").pathname), false, `code must skip ${p}`);
  }
  for (const p of ["/sign-in", "/setup"]) assert.equal(checked(p), false, p);
  for (const p of ["/", "/tickets", "/tickets/126", "/api/app/v1/tickets", "/api/app/v1/runs/x", "/settings/bridges", "/settings/users", "/setup/x", "/sign-in/x", "/connect", "/connect/v1", "/connect/v2/hello", "/connectx/v1/hello", "/api/connect/v1/sync", "/x/connect/v1/hello", "/Connect/v1/hello"])
    assert.equal(checked(p), true, `login must be checked on ${p}`);
  assert.equal(CONNECT_PREFIX, "/connect/v1/");
});

const golden = (name: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${name}.json`), "utf8"));
test("golden messages fit the schema check", () => {
  checkMessage("hello", golden("hello"));
  checkMessage("sync", golden("sync"));
  checkMessage("bye", golden("bye"));
  for (const r of golden("sync").records) {
    if (r.kind.startsWith("merge_")) assert.equal(KINDS[r.kind], undefined, "an old Bridge's merger records are ignored");
    else assert.equal(check(KINDS[r.kind], r.data), null, r.kind);
  }
  // and the answers the protocol shows fit their own definitions
  for (const [name, def] of [["hello_answer", "HelloAnswer"], ["sync_answer", "SyncAnswer"], ["bye_answer", "ByeAnswer"], ["refusal", "RefusalAnswer"]])
    assert.equal(check({ $ref: `#/$defs/${def}` }, golden(name)), null, name);
});

test("schema check refuses what does not fit", () => {
  const ok = { schema: "torca.cloud/1", message: "bye", clock: "2026-12-16T10:00:07Z" };
  checkMessage("bye", { ...ok, unknown_member: { deep: [1, 2] } }); // unknown members are kept
  for (const bad of [{ ...ok, clock: "yesterday" }, { ...ok, clock: undefined }, { ...ok, message: "hello" }, { ...ok, reason: 5 }, { ...ok, reason: "a\u0000b" }]) {
    assert.throws(() => checkMessage("bye", JSON.parse(JSON.stringify(bad))), (e) => e instanceof Refusal && e.status === 400, JSON.stringify(bad));
  }
  assert.match(check(KINDS.ticket, { id: 0, state: "x" }) ?? "", /id: must be at least 1/);
  assert.match(check(KINDS.host, { host: "h", accepting: true, slots_used: 1.5, slots_limit: 2 }) ?? "", /slots_used: must be integer/);
});

test("a host record: the load and settings of the next Bridge are checked, the older record stays valid", () => {
  const old = { host: "h", accepting: true, slots_used: 1, slots_limit: 2 };
  assert.equal(check(KINDS.host, old), null, "no load, no settings: still valid");
  const now = { ...old, slots_max: 8, cpu_pct: 12.5, mem_pct: 40, busy: false, busy_reason: null, memory_free_gb: 9.5, memory_total_gb: 16 };
  assert.equal(check(KINDS.host, now), null);
  assert.equal(check(KINDS.host, { ...now, settings: null }), null);
  const settings = { limit: 8, slots_mode: "auto", busy_above_pct: 70, resume_below_pct: 60, min_free_disk_gb: 20, min_free_ram_gb: 4, start_step: 2, start_settle_s: 60, capabilities: ["git"], allowed_repos: ["o/r"], from_file: ["limit"] };
  assert.equal(check(KINDS.host, { ...now, settings }), null);
  assert.equal(check(KINDS.host, { ...now, settings: { limit: 8 } }), null, "every setting but limit is optional");
  assert.match(check(KINDS.host, { ...now, settings: { slots_mode: "auto" } }) ?? "", /settings.limit: is required/);
  assert.match(check(KINDS.host, { ...now, settings: { limit: 0 } }) ?? "", /settings.limit: must be at least 1/);
  assert.match(check(KINDS.host, { ...now, settings: { limit: 8, from_file: [1] } }) ?? "", /from_file\[0\]: must be string/);
  assert.match(check(KINDS.host, { ...now, cpu_pct: 101 }) ?? "", /cpu_pct: must be at most 100/);
  assert.match(check(KINDS.host, { ...now, mem_pct: -1 }) ?? "", /mem_pct: must be at least 0/);
  assert.match(check(KINDS.host, { ...now, busy: "yes" }) ?? "", /busy: must be/);
});

test("queue records: plan and tqueue are checked, an unknown member is kept, a Bridge without them stays valid", () => {
  const recs = golden("sync").records as { kind: string; data: Record<string, unknown> }[];
  const plan = recs.find((r) => r.kind === "plan")!.data;
  const tq = recs.find((r) => r.kind === "tqueue")!.data;
  assert.equal(check(KINDS.plan, { ...plan, later_member: { x: 1 } }), null);
  assert.equal(check(KINDS.tqueue, { ...tq, later_member: true }), null);
  assert.equal(check(KINDS.plan, { ...plan, tickets: [] }), null, "an empty plan");
  assert.notEqual(check(KINDS.plan, { ...plan, tickets: [{ ticket_id: 0 }] }), null, "ticket ids start at 1");
  assert.notEqual(check(KINDS.plan, { ...plan, at: "soon" }), null);
  assert.notEqual(check(KINDS.tqueue, { ...tq, id: "fast lane" }), null, "a queue id is q_…");
  assert.notEqual(check(KINDS.tqueue, { ...tq, share_pct: 101 }), null);
  // torca 1.10: tags and counts are optional (an older Bridge sends none) and checked when sent
  const old = { ...tq };
  for (const k of ["tags", "in_review", "blocked", "stuck", "needs_attention"]) delete old[k];
  assert.equal(check(KINDS.tqueue, old), null, "a record without the new fields");
  assert.equal(check(KINDS.tqueue, { ...old, tags: ["billing", "nightly"], in_review: 1, blocked: 3, stuck: 2, needs_attention: true }), null, "a record with them");
  assert.notEqual(check(KINDS.tqueue, { ...old, blocked: -1 }), null);
  assert.notEqual(check(KINDS.tqueue, { ...old, tags: "billing" }), null);
  // a ticket and a project from before queues (no queue, band, priority_set_*) still fit
  const t = { ...recs.find((r) => r.kind === "ticket")!.data };
  for (const k of ["queue", "band", "priority_set_by", "priority_set_at"]) delete t[k];
  assert.equal(check(KINDS.ticket, t), null);
  assert.equal(check(KINDS.project, { name: "web" }), null);
});

test("body over the limit is refused, packed or not", async () => {
  const req = (body: Uint8Array, headers: Record<string, string> = {}) => new Request("http://x/connect/v1/sync", { method: "POST", body: new Uint8Array(body), headers });
  const big = Buffer.alloc(LIMITS.max_body_bytes + 1, 0x20);
  const tooLarge = (e: unknown) => e instanceof Refusal && e.status === 413;
  await assert.rejects(readBody(req(big)), tooLarge);
  // small when packed, over the limit when unpacked
  const bomb = gzipSync(big);
  assert.ok(bomb.length < 10_000);
  await assert.rejects(readBody(req(bomb, { "content-encoding": "gzip" })), tooLarge);
  // exactly at the limit passes, packed and not
  const max = Buffer.alloc(LIMITS.max_body_bytes, 0x20);
  assert.equal((await readBody(req(max))).length, LIMITS.max_body_bytes);
  assert.equal((await readBody(req(gzipSync(max), { "content-encoding": "gzip" }))).length, LIMITS.max_body_bytes);
  await assert.rejects(readBody(req(Buffer.from("not gzip"), { "content-encoding": "gzip" })), (e) => e instanceof Refusal && e.status === 400);
  await assert.rejects(readBody(req(Buffer.from("{}"), { "content-encoding": "br" })), (e) => e instanceof Refusal && e.status === 400);
});

test("a finished run is stored as the screens count it: by its outcome", () => {
  const of = (outcome: string | null) => runState("finished", outcome);
  assert.deepEqual(["success", "no_changes"].map(of), ["completed", "completed"]);
  assert.deepEqual(["task_failed", "timeout", "infra_failure", "quota_exhausted", "auth_expired"].map(of), Array(5).fill("failed"));
  assert.deepEqual(["cancelled", "declined"].map(of), ["cancelled", "cancelled"]);
  assert.equal(of(null), "finished");
  assert.equal(runState("running", null), "running");
});
