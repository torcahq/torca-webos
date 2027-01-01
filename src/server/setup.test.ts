import assert from "node:assert/strict";
import { test } from "node:test";

import { afterDone } from "./setup.ts";

test("before setup is done, every page shows", () => {
  for (const page of ["address", "connect", "wait"] as const) assert.equal(afterDone(page, false), null);
});
test("after it, the address page goes to General and the others to Bridges", () => {
  assert.equal(afterDone("address", true), "/settings/general");
  assert.equal(afterDone("connect", true), "/settings/bridges");
  assert.equal(afterDone("wait", true), "/settings/bridges");
});
