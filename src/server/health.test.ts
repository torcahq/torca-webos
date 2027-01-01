import assert from "node:assert/strict";
import { test } from "node:test";

import { needsLogin } from "../ingest/paths.ts";
import { health } from "./health.ts";

test("/healthz needs no login", () => assert.equal(needsLogin("/healthz"), false));

test("a database that answers gives ok and the version", async () => {
  assert.deepEqual(await health(async () => 1, "1.2.3"), { status: 200, body: { ok: true, version: "1.2.3" } });
});

test("a database that fails gives 503 and nothing else", async () => {
  const r = await health(async () => {
    throw new Error("password authentication failed for postgres://u:secret@h/d");
  }, "1.2.3");
  assert.deepEqual(r, { status: 503, body: { ok: false } });
});

test("a database that does not answer in 2 seconds gives 503", async () => {
  const t = Date.now();
  const r = await health(() => new Promise(() => {}), "1.2.3");
  assert.equal(r.status, 503);
  assert.ok(Date.now() - t < 3000);
});
