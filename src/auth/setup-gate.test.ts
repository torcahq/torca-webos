import assert from "node:assert/strict";
import { test } from "node:test";

import { setupGate } from "./setup-gate.ts";

const me = (role: "admin" | "member") => ({ ok: true as const, me: { id: "u", userName: "u", name: "u", role } });

test("a visitor without a session goes to sign-in", () => assert.equal(setupGate({ ok: false }), "sign-in"));
test("a member is refused", () => assert.equal(setupGate(me("member")), "refuse"));
test("an admin sees the page", () => assert.equal(setupGate(me("admin")), "show"));
