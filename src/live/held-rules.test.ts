import assert from "node:assert/strict";
import { test } from "node:test";

import { approveLabel, outcomeLine, outcomeOf, selectShown, shownState, toggle, type Selection } from "./held-rules.ts";

const B = "00000000-0000-4000-8000-000000000001";
const D = "ab".repeat(32);
const row = (id: number, digest: string | null = D) => ({ bridgeId: B, id, digest, title: `T${id}` });

test("a selection keeps the digest each ticket was shown with, across pages and filters", () => {
  let s: Selection = {};
  s = selectShown(s, [row(1), row(2), row(3, null)], true);
  assert.deepEqual(Object.keys(s).sort(), [`${B}/1`, `${B}/2`], "a row without a shown text is not selectable");
  assert.equal(s[`${B}/1`].digest, D);
  // next page: the first page's tickets stay selected, and the button says they are not shown
  s = toggle(s, row(40, "cd".repeat(32)), true);
  const l = approveLabel(s, [row(40)]);
  assert.equal(l.text, "Approve 3");
  assert.equal(l.note, "2 of them not on this page");
  // a filter that hides them keeps them
  assert.equal(approveLabel(s, []).hidden, 3);
  assert.equal(shownState(s, [row(1), row(2), row(3, null)]), "all");
  assert.equal(shownState(s, [row(1), row(9)]), "some");
  // Select all shown is this page only: clearing it leaves other pages' tickets
  s = selectShown(s, [row(1), row(2)], false);
  assert.deepEqual(Object.keys(s), [`${B}/40`]);
});

test("120 tickets in three requests: one action, some refused, each skip with its reason", () => {
  const t = Array.from({ length: 120 }, (_, i) => i + 1);
  const asked = [
    { id: "R1", bridge_id: B, tickets: t.slice(0, 50) },
    { id: "R2", bridge_id: B, tickets: t.slice(50, 100) },
    { id: "R3", bridge_id: B, tickets: t.slice(100) },
  ];
  const before = [{ bridge_id: B, id: 121, reason: "Its text changed after you selected it. Look at it again." }];
  const waiting = outcomeOf(asked, [{ id: "R1", state: "done", code: null, reason: null, result: { approved: t.slice(0, 50), unchanged: [], skipped: [] } }], before);
  assert.equal(waiting.finished, false);
  assert.match(outcomeLine(waiting, 121), /^Waiting for the Bridge… 121 tickets asked in 3 requests\./);
  const views = [
    { id: "R1", state: "done", code: null, reason: null, result: { approved: t.slice(0, 49), unchanged: [], skipped: [{ id: 50, reason: "text changed" }] } },
    { id: "R2", state: "refused", code: "changed", reason: null, result: { approved: [], unchanged: [], skipped: [{ id: 51, reason: "text changed" }] } },
    { id: "R3", state: "done", code: null, reason: null, result: { approved: t.slice(100, 119), unchanged: [120], skipped: [] } },
  ];
  const o = outcomeOf(asked, views, before);
  assert.equal(o.finished, true);
  assert.equal(o.approved, 49 + 19);
  assert.equal(o.unchanged, 1);
  assert.equal(o.notDone, 1);
  // 121 (here), 50, 51 (Bridge), 52…100 (the refused request's others)
  assert.equal(o.skipped.length, 1 + 1 + 1 + 49);
  assert.equal(o.skipped.find((s) => s.id === 60)?.reason, "It changed on the Bridge; nothing was approved.");
  assert.equal(o.skipped.find((s) => s.id === 50)?.reason, "text changed");
  assert.equal(outcomeLine(o, 121), "68 of 121 approved · 1 ready already · 52 skipped.");
});
