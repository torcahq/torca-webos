import assert from "node:assert/strict";
import { test } from "node:test";

import { setupGate } from "../auth/setup-gate.ts";
import { connectState } from "./connect-step.ts";

const me = (role: "admin" | "member") => ({ ok: true as const, me: { id: "u", userName: "u", name: "u", role } });

test("the connect page refuses a visitor and a member, and shows an admin", () => {
  assert.equal(setupGate({ ok: false }), "sign-in");
  assert.equal(setupGate(me("member")), "refuse");
  assert.equal(setupGate(me("admin")), "show");
});

test("no Bridge asks for a name", () => assert.equal(connectState({ bridge: null, madeToken: false, tokenFailed: false }), "no-bridge"));
test("a Bridge without a token offers to make one", () =>
  assert.equal(connectState({ bridge: { hasToken: false }, madeToken: false, tokenFailed: false }), "no-token"));
test("a token just made is shown", () =>
  assert.equal(connectState({ bridge: { hasToken: true }, madeToken: true, tokenFailed: false }), "token-made"));
test("a failed token keeps the Bridge and offers the token again", () =>
  assert.equal(connectState({ bridge: { hasToken: false }, madeToken: false, tokenFailed: true }), "token-failed"));
test("after a reload a Bridge with a token offers a new one", () =>
  assert.equal(connectState({ bridge: { hasToken: true }, madeToken: false, tokenFailed: false }), "has-token"));
