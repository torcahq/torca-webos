import assert from "node:assert/strict";
import { test } from "node:test";

import { stalled, STALL_MS, waitWords } from "./wait-step.ts";

const p = (state: "nothing" | "hello" | "data", tickets = 0, machines = 0) => ({ state, tickets, machines });

test("words for each state", () => {
  assert.equal(waitWords(p("nothing")), "Waiting for the connect command on the Bridge machine");
  assert.equal(waitWords(p("hello")), "Connected. Waiting for the first data.");
  assert.equal(waitWords(p("data", 12, 1)), "Receiving data: 12 tickets, 1 machine");
});

test("it is stalled after 2 minutes, never once data is there", () => {
  assert.equal(stalled("nothing", STALL_MS - 1), false);
  assert.equal(stalled("hello", STALL_MS), true);
  assert.equal(stalled("data", STALL_MS * 5), false);
});
