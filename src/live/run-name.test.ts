import assert from "node:assert/strict";
import { test } from "node:test";

import { runName } from "./format.ts";

const run = { ticketId: null, project: null, title: null, jobKey: "" };

test("a run of a ticket is named by its ticket", () => {
  assert.deepEqual(runName({ ticketId: 7, project: "web", title: "Fix it", jobKey: "torca:i:tickets:7:r1" }), { key: "#7", project: "web", title: "Fix it" });
});

test("a test run of the merger is named by what it tests, never #?", () => {
  const r = runName({ ...run, jobKey: "torca:c7e8818a:merger:web-app.head.c864d5e93645:r1" });
  assert.deepEqual(r, { key: "merge test", project: "web-app", title: "Test of web-app at c864d5e, started by the merger" });
  assert.equal(runName({ ...run, jobKey: "torca:i:merger:my.dotted.app.bisect.c864d5e93645:r2" }).project, "my.dotted.app");
});

test("any other run without a ticket says so", () => {
  assert.equal(runName({ ...run, jobKey: "torca:i:other:x:r1" }).key, "no ticket");
});
