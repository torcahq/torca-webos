import assert from "node:assert/strict";
import { test } from "node:test";

import { CODE_MAX, codeFromHash } from "./setup-link.ts";

test("a valid code is read, with or without the #", () => {
  assert.equal(codeFromHash("#code=ABCD-EFGH-JKLM"), "ABCD-EFGH-JKLM");
  assert.equal(codeFromHash("code=ABCD-EFGH-JKLM"), "ABCD-EFGH-JKLM");
});

test("lower case becomes capitals", () => {
  assert.equal(codeFromHash("#code=abcd-efgh-2345"), "ABCD-EFGH-2345");
});

test("no code gives null", () => {
  assert.equal(codeFromHash(""), null);
  assert.equal(codeFromHash("#"), null);
  assert.equal(codeFromHash("#code="), null);
  assert.equal(codeFromHash("#code=%20"), null);
});

test("other parameters are ignored", () => {
  assert.equal(codeFromHash("#a=1&code=ABCD-EFGH-JKLM&b=2"), "ABCD-EFGH-JKLM");
  assert.equal(codeFromHash("#a=1&b=2"), null);
  assert.equal(codeFromHash("#mycode=ABCD"), null);
});

test("an operator's own code is read as it was set, in capitals", () => {
  for (const own of ["my_own.code", "Setup-2027!", "a&b+c%d#e f"]) assert.equal(codeFromHash(`#code=${encodeURIComponent(own)}`), own.toUpperCase());
});

test("rubbish gives null", () => {
  for (const h of ["#code=A%00B", "#code=A%0AB", "#ABCD-EFGH"]) assert.equal(codeFromHash(h), null, h);
});

test("an over-long code gives null", () => {
  assert.equal(codeFromHash(`#code=${"A".repeat(CODE_MAX)}`), "A".repeat(CODE_MAX));
  assert.equal(codeFromHash(`#code=${"A".repeat(CODE_MAX + 1)}`), null);
});
