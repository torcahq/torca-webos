import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ensureSecrets } from "../../scripts/secrets.ts";
import { envSigner } from "./signing.ts";

test("keys are made once, kept private, and the environment wins", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "torca-secrets-")), "data");
  const one: Record<string, string | undefined> = { AUTH_SECRET: "from-the-environment" };
  assert.deepEqual(ensureSecrets(dir, one), ["TOKEN_HMAC_KEY", "REQUEST_SIGNING_KEY"]);
  assert.equal(one.AUTH_SECRET, "from-the-environment");
  assert.ok(!readFileSync(join(dir, "secrets.json"), "utf8").includes("from-the-environment"));
  assert.equal(statSync(join(dir, "secrets.json")).mode & 0o777, 0o600);
  assert.ok(envSigner(one), "the signing key is one the app accepts");
  const two: Record<string, string | undefined> = { AUTH_SECRET: "x" };
  assert.deepEqual(ensureSecrets(dir, two), []);
  assert.equal(two.TOKEN_HMAC_KEY, one.TOKEN_HMAC_KEY);
});
