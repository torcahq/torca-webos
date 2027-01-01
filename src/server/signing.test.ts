/**
 * Signing against the protocol's own test vectors (test/contracts/cloud/signing.json and the signed golden answers,
 * copied unchanged from torca's tests/contracts/cloud/), and the argument checks of src/server/requests.ts.
 */
import assert from "node:assert/strict";
import { verify, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { canonicalJson, envSigner, helloKeys, signedBytes, signerFromSeed } from "./signing.ts";
import { checkArgs, CREATED_BY, reverseOf, ulid, ULID } from "./requests.ts";
import { withRequests } from "../ingest/requests.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const golden = (n: string) => JSON.parse(readFileSync(join(root, "test", "contracts", "cloud", `${n}.json`), "utf8"));
const vectors = golden("signing");
const testSigner = () => signerFromSeed(Buffer.from(vectors.test_key.seed_utf8, "utf8"), vectors.test_key.key_id);
const SPKI = Buffer.from("302a300506032b6570032100", "hex");
const verifies = (pub: string, req: Record<string, unknown>) =>
  verify(null, signedBytes(req), createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(pub, "base64url")]), format: "der", type: "spki" }), Buffer.from(req.signature as string, "base64url"));

test("canonical JSON matches every vector, and refuses what is not canonical", () => {
  for (const c of vectors.canonical) assert.equal(canonicalJson(c.value), c.bytes_utf8);
  assert.throws(() => canonicalJson(1.5));
  assert.throws(() => canonicalJson({ ключ: 1 }));
  assert.throws(() => canonicalJson(9007199254740992));
  assert.throws(() => canonicalJson([1e300]));
  assert.throws(() => canonicalJson({ s: "\ud800" }), "lone surrogate");
});

test("the test key gives the protocol's public key and its exact signature", () => {
  const s = testSigner();
  assert.equal(s.publicKey, vectors.test_key.public_key);
  const raw = vectors.request.raw;
  assert.equal(signedBytes(raw).toString("utf8"), vectors.request.signed_bytes_utf8);
  assert.equal(s.sign(raw), raw.signature, "Ed25519 is deterministic: the same bytes, the same signature");
});

test("every signed golden request verifies under the test key, and this code signs them the same", () => {
  const s = testSigner();
  for (const f of ["sync_answer_tickets", "sync_answer_host", "sync_answer_queues"]) {
    for (const r of golden(f).requests) {
      assert.ok(verifies(vectors.test_key.public_key, r), `${f} ${r.name}`);
      assert.equal(s.sign(r), r.signature, `${f} ${r.name}`);
      assert.ok(!verifies(vectors.test_key.public_key, { ...r, args: { ...r.args, extra: 1 } }), "a changed request does not verify");
    }
  }
});

test("the key is read from REQUEST_SIGNING_KEY only, and never echoed", () => {
  assert.equal(envSigner({}), null);
  assert.deepEqual(helloKeys({}), []);
  const bad = "torca_sk_SECRET-but-wrong-length";
  assert.throws(() => envSigner({ REQUEST_SIGNING_KEY: bad }), (e: Error) => !e.message.includes(bad) && !e.message.includes("SECRET"));
  assert.deepEqual(helloKeys({ REQUEST_SIGNING_KEY: bad }), [], "a bad key offers no key");
  const good = "torca_sk_" + Buffer.from(vectors.test_key.seed_utf8).toString("base64url");
  const keys = helloKeys({ REQUEST_SIGNING_KEY: good });
  assert.equal(keys.length, 1);
  assert.equal(keys[0].public_key, vectors.test_key.public_key);
  assert.ok(!JSON.stringify(keys).includes(good.slice(9)), "hello_answer.keys carries the public key only");
});

test("arguments are checked field by field", () => {
  const d = "a".repeat(64);
  assert.ok(checkArgs("ticket.approve", { tickets: [{ id: 42, digest: d }] }));
  assert.equal(checkArgs("ticket.approve", { tickets: [{ id: 42, digest: d, title: "x" }] }), null, "extra member");
  assert.equal(checkArgs("ticket.approve", { tickets: [{ id: 42, digest: d }], more: 1 }), null);
  assert.equal(checkArgs("ticket.approve", { tickets: [{ id: "42", digest: d }] }), null, "a string for a number");
  assert.equal(checkArgs("ticket.approve", { tickets: [{ id: 42, digest: "A".repeat(64) }] }), null, "upper-case digest");
  assert.equal(checkArgs("ticket.approve", { tickets: [{ id: 42, digest: d }, { id: 42, digest: "b".repeat(64) }] }), null, "one id, two digests");
  assert.equal(checkArgs("ticket.approve", { tickets: [] }), null);
  assert.equal(checkArgs("ticket.approve", { tickets: Array.from({ length: 51 }, (_, i) => ({ id: i + 1, digest: d })) }), null);
  assert.ok(checkArgs("ticket.hold", { ticket_ids: [1, 2] }));
  assert.equal(checkArgs("ticket.hold", { ticket_ids: [0] }), null);
  assert.equal(checkArgs("ticket.hold", { ticket_ids: [1.5] }), null);
  assert.ok(checkArgs("ticket.set_priority", { ticket_id: 1, priority: "urgent" }));
  assert.ok(checkArgs("ticket.set_priority", { ticket_id: 1, priority: 100 }));
  for (const p of [true, 1.5, 101, -1, "top", null]) assert.equal(checkArgs("ticket.set_priority", { ticket_id: 1, priority: p }), null, String(p));
  assert.ok(checkArgs("ticket.move", { ticket_id: 1, to: "top" }));
  assert.ok(checkArgs("ticket.move", { ticket_id: 1, before: 9 }));
  assert.equal(checkArgs("ticket.move", { ticket_id: 1, to: "top", before: 9 }), null, "exactly one of to and before");
  assert.equal(checkArgs("ticket.move", { ticket_id: 1 }), null);
  assert.equal(checkArgs("ticket.move", { ticket_id: 1, to: "up" }), null);
  assert.ok(checkArgs("pause_host", { host: "worker-1" }));
  for (const h of ["host:x", "a/b", "-x", "", "x".repeat(64)]) assert.equal(checkArgs("pause_host", { host: h }), null, h);
  assert.equal(checkArgs("resume_host", { host: "w", until: null }), null);
  assert.equal(checkArgs("pause_host", null), null);
  assert.equal(checkArgs("pause_host", ["w"]), null);
});

test("ids and requesters have the protocol's form", () => {
  for (let i = 0; i < 50; i++) assert.match(ulid(new Date()), ULID);
  assert.ok(CREATED_BY.test("cloud:aB3dE5fG"));
  assert.ok(!CREATED_BY.test("cloud:_x"));
  assert.ok(!CREATED_BY.test("cloud:" + "a".repeat(64)));
});

test("an Undo is built from the result", () => {
  const createdAt = new Date("2026-12-16T10:00:00Z");
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "ticket.approve", args: {}, result: { approved: [4, 5], unchanged: [6], skipped: [] } }), [{ name: "ticket.hold", args: { ticket_ids: [4, 5] } }]);
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "ticket.approve", args: {}, result: { approved: [], unchanged: [6] } }), []);
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "ticket.set_priority", args: {}, result: { ticket_id: 4, changed: true, old_priority: 50, priority: 80, old_before: 9 } }), [{ name: "ticket.set_priority", args: { ticket_id: 4, priority: 50 } }], "its old neighbour is gone: the priority only");
  const line = (neighbourPriority: number | null, more = {}) => reverseOf({ createdAt, now: createdAt, neighbourPriority, name: "ticket.set_priority", args: {}, result: { ticket_id: 4, changed: true, old_priority: 50, priority: 80, old_before: 9, old_band: "normal", band: "high", ...more } });
  assert.deepEqual(line(50), [{ name: "ticket.move", args: { ticket_id: 4, before: 9 } }], "one move brings back place and priority");
  assert.deepEqual(line(70), [{ name: "ticket.set_priority", args: { ticket_id: 4, priority: 50 } }], "the neighbour has another priority now: a move would take that one");
  assert.deepEqual(line(100, { old_priority: 100, old_band: "urgent" }), [{ name: "ticket.set_priority", args: { ticket_id: 4, priority: 100 } }], "a move never makes a ticket urgent");
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "ticket.move", args: {}, result: { ticket_id: 4, changed: true, old_priority: 50, priority: 50, old_before: null } }), [{ name: "ticket.move", args: { ticket_id: 4, to: "bottom" } }]);
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "ticket.move", args: {}, result: { ticket_id: 4, changed: false } }), []);
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "resume_host", args: {}, result: { host: "w", lifted: false } }), []);
  assert.deepEqual(reverseOf({ createdAt, now: createdAt, name: "pause_host", args: {}, result: { host: "w", paused: true, since: "2026-12-16T10:00:07Z" } }), [], "a pause that is set is lifted by Resume only");
});

test("the answer carries the signed texts byte for byte", () => {
  const r = golden("sync_answer_tickets").requests[0];
  const text = canonicalJson(r);
  const body = withRequests({ schema: "torca.cloud/1", message: "sync_answer", position: { events: 1 }, requests: [], next_interval_s: 3 }, [text, text]);
  assert.ok(body.includes(`"requests":[${text},${text}]`));
  const parsed = JSON.parse(body);
  assert.equal(parsed.requests.length, 2);
  assert.ok(verifies(vectors.test_key.public_key, parsed.requests[0]));
  assert.equal(withRequests({ a: 1, requests: [] }, []), '{"a":1,"requests":[]}');
});
