/** The tag filter of /queues and the tags line (`npm run test:api`). Made-up data only. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { filterByTags, tagHref, tagsInUse, tagsLine, tagsOf, toggleTag } from "./queue-tags.ts";

const qs = [
  { name: "white-snow", tags: ["billing", "nightly"] },
  { name: "red-fox", tags: ["billing"] },
  { name: "blue-owl", tags: [] },
  { name: "old-bridge" },
];

test("the line under the name: the tags, or 'no tags'", () => {
  assert.equal(tagsLine(["billing", "nightly"]), "billing · nightly");
  assert.deepEqual([[], undefined, null].map(tagsLine), ["no tags", "no tags", "no tags"]);
});

test("one tag, two tags (all must match) and an unknown tag", () => {
  assert.deepEqual(filterByTags(qs, ["billing"]).map((q) => q.name), ["white-snow", "red-fox"]);
  assert.deepEqual(filterByTags(qs, ["billing", "nightly"]).map((q) => q.name), ["white-snow"]);
  assert.deepEqual(filterByTags(qs, ["nightly", "unknown"]), []);
  assert.deepEqual(filterByTags(qs, ["nope"]), []);
  assert.equal(filterByTags(qs, []).length, 4);
});

test("chips come from the tags in use; none in use: none", () => {
  assert.deepEqual(tagsInUse(qs), ["billing", "nightly"]);
  assert.deepEqual(tagsInUse([{ tags: [] }, {}]), []);
});

test("the address: ?tag=a&tag=b, toggled, the rest of the query kept", () => {
  assert.deepEqual(tagsOf("a"), ["a"]);
  assert.deepEqual(tagsOf(["a", "b", "a", " "]), ["a", "b"]);
  assert.deepEqual(tagsOf(undefined), []);
  assert.equal(tagHref({ queue: "x", tag: "old" }, ["a", "b"]), "/queues?queue=x&tag=a&tag=b");
  assert.equal(tagHref({}, []), "/queues");
  assert.deepEqual(toggleTag(["a"], "b"), ["a", "b"]);
  assert.deepEqual(toggleTag(["a", "b"], "a"), ["b"]);
});
