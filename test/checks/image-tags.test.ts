/** Which names a released image takes (scripts/image-tags.sh). */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";

const tags = (version: string, ...released: string[]) =>
  execFileSync("sh", ["scripts/image-tags.sh", version], { input: released.map((r) => `${r}\n`).join(""), encoding: "utf8" }).trim().split("\n").join(" ");

test("each name moves only to the highest version it covers", () => {
  assert.equal(tags("1.0.0"), "1.0.0 1.0 1 latest");
  assert.equal(tags("1.0.1", "1.0.0", "1.1.0"), "1.0.1 1.0");
  assert.equal(tags("1.10.0", "1.9.0"), "1.10.0 1.10 1 latest");
  assert.equal(tags("1.9.1", "1.9.0", "2.0.0"), "1.9.1 1.9 1");
  assert.equal(tags("1.1.1", "1.1.0", "1.10.0", "11.1.5"), "1.1.1 1.1");
});

test("a candidate takes no other name", () => assert.equal(tags("1.1.0-rc1", "1.0.0"), "1.1.0-rc1"));

test("a candidate reads the whole list, too", () => {
  const many = Array.from({ length: 40_000 }, (_, i) => `1.0.${i}`); // more than a pipe holds
  assert.equal(tags("1.1.0-rc1", ...many), "1.1.0-rc1");
});
