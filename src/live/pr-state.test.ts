import assert from "node:assert/strict";
import { test } from "node:test";

import { prState, prWord } from "./pr-state.ts";

const pr = "https://example.org/acme/web/pull/7";

test("a ticket whose pull request is open, draft, merged, closed and in conflict", () => {
  const t = { state: "in_review", prUrl: pr };
  assert.equal(prState(t, { pr_state: "open", conflict_paths: [] }), "open");
  assert.equal(prState(t, { pr_state: "draft" }), "draft");
  assert.equal(prState({ ...t, state: "done" }, { pr_state: "merged" }), "merged");
  assert.equal(prState({ ...t, state: "cancelled" }, { pr_state: "closed" }), "closed");
  assert.equal(prState(t, { pr_state: "open", conflict_paths: ["src/a.py"] }), "conflict");
  assert.equal(prState(t, { pr_state: "open", gate_state: "conflict" }), "conflict");
  assert.equal(prState(t, { pr_state: "conflict" }), "conflict");
});

test("a merged or closed pull request stays so, whatever the landing check said before", () => {
  assert.equal(prState({ state: "done", prUrl: pr }, { pr_state: "merged", conflict_paths: ["x"] }), "merged");
  assert.equal(prState({ state: "cancelled", prUrl: pr }, { pr_state: "closed", gate_state: "conflict" }), "closed");
});

test("without landing data: from the ticket; no pull request, no state", () => {
  assert.equal(prState({ state: "in_review", prUrl: pr }), "open");
  assert.equal(prState({ state: "done", prUrl: pr }, null), "merged");
  assert.equal(prState({ state: "running", prUrl: null }), null);
  assert.equal(prState({ state: "in_review", prUrl: null }), null);
  assert.equal(prState({ state: "ready", prUrl: pr }), null);
  assert.equal(prWord("conflict"), "PR conflict");
  assert.equal(prWord(null), null);
});
