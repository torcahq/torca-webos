/** Ticket source, group and release: protocol check and the URL rule, no database (`npm run test:api`). The stored result is tested in test/db/sets.test.ts. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { parseSetId, setId, sourceFull, sourceOf, sourceText, webHref } from "../live/format.ts";
import { check, KINDS } from "./protocol.ts";
import { webUrl } from "./store.ts";

const NINE = {
  source_system: "tracker", source_type: "task", source_id: "10412", source_key: "APP-12.1", source_parent: "APP-12",
  source_url: "https://tracker.example.com/browse/APP-12.1", source_rev: "7", group: "APP-12", release: "2.0",
};

test("a ticket record with the nine fields, with some, with none or with nulls fits the protocol", () => {
  assert.equal(check(KINDS.ticket, { id: 1, state: "ready", ...NINE }), null);
  assert.equal(check(KINDS.ticket, { id: 1, state: "ready", source_system: "tracker", source_type: "task", group: "G", release: "1" }), null);
  assert.equal(check(KINDS.ticket, { id: 1, state: "ready" }), null);
  assert.equal(check(KINDS.ticket, { id: 1, state: "ready", ...Object.fromEntries(Object.keys(NINE).map((k) => [k, null])) }), null);
});

test("the nine fields must be strings or null", () => {
  for (const k of Object.keys(NINE)) assert.match(check(KINDS.ticket, { id: 1, state: "ready", [k]: 5 }) ?? "", new RegExp(k), k);
});

test("source_url is kept only as an http or https link without credentials", () => {
  for (const ok of ["http://tracker.example.com/x", "https://tracker.example.com/a/b?c=1#d", "HTTPS://tracker.example.com/", " https://tracker.example.com/x "]) assert.equal(webUrl(ok), ok.trim(), ok);
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "ftp://tracker.example.com/x", "//tracker.example.com/x", "/x", "tracker.example.com/x", "https://u:p@tracker.example.com/", "https://u@tracker.example.com/", "http://", "", "   ", null, undefined, 5, {}, ["https://tracker.example.com/"]])
    assert.equal(webUrl(bad), null, String(bad));
});

test("the screens link only web URLs", () => {
  assert.equal(webHref("https://tracker.example.com/x"), "https://tracker.example.com/x");
  for (const bad of ["javascript:alert(1)", "data:text/html,x", "", null, undefined]) assert.equal(webHref(bad), undefined);
});

test("source: null when every part is empty; the type and key as text", () => {
  const none = { sourceSystem: null, sourceType: null, sourceId: null, sourceKey: null, sourceParent: null, sourceUrl: null, sourceRev: null };
  assert.equal(sourceOf(none), null);
  assert.equal(sourceText(sourceOf(none)), undefined);
  const s = sourceOf({ ...none, sourceSystem: "tracker", sourceType: "task", sourceKey: "APP-12.1", sourceId: "10412" });
  assert.deepEqual(s, { system: "tracker", id: "10412", key: "APP-12.1", type: "task", parent: null, url: null, rev: null });
  assert.equal(sourceText(s), "task APP-12.1");
  assert.equal(sourceFull(s), "tracker · task · APP-12.1");
  // a Bridge that does not share tickets sends only system and type
  assert.equal(sourceText(sourceOf({ ...none, sourceSystem: "tracker", sourceType: "story" })), "story");
  assert.equal(sourceText(sourceOf({ ...none, sourceSystem: "tracker" })), "tracker");
  assert.equal(sourceText(sourceOf({ ...none, sourceId: "10412" })), "10412");
});

test("a group or release key in ?open= is URL-encoded and may name its Bridge", () => {
  const bridge = "11111111-1111-4111-8111-111111111111";
  for (const key of ["APP-12", "2.0", "a b/c?d&e=f#g", "ünï", "x@y", "100%", "a@" + bridge]) {
    assert.deepEqual(parseSetId(setId(key)), { key, bridgeId: undefined }, key);
    assert.deepEqual(parseSetId(setId(key, bridge)), { key, bridgeId: bridge }, key);
  }
  assert.equal(setId("a b/c"), "a%20b%2Fc");
  assert.equal(parseSetId("%E0%A4%A").key, "%E0%A4%A", "a bad escape from a hand-made link does not throw");
});
