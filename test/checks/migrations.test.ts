/** A migration that Drizzle would skip, or one edited after release, breaks a database without a warning. */
import assert from "node:assert/strict";
import { appendFileSync, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { problems, readChecksums, update } from "../../scripts/checksum-migrations.ts";

const MIGRATIONS = join(import.meta.dirname, "..", "..", "db", "migrations");
const FIRST = "0000_init";

test("migrations are in the journal, in order, and unchanged", () => assert.deepEqual(problems(MIGRATIONS), []));

/** A copy with a second, correct migration, to break in one place. */
function copy(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "migrations-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(MIGRATIONS, dir, { recursive: true });
  const journal = join(dir, "meta", "_journal.json");
  const edit = (f: (entries: { tag: string; when: number }[]) => void) => {
    const j = JSON.parse(readFileSync(journal, "utf8"));
    f(j.entries);
    writeFileSync(journal, JSON.stringify(j));
  };
  const sums = (f: (s: Record<string, string>) => void) => {
    const s = readChecksums(dir);
    f(s);
    writeFileSync(join(dir, "checksums.json"), JSON.stringify(s));
  };
  writeFileSync(join(dir, "9998_second.sql"), "select 1;\n");
  edit((e) => e.push({ tag: "9998_second", when: e[e.length - 1].when + 1 }));
  sums((s) => Object.assign(s, update(dir).sums));
  assert.deepEqual(problems(dir), []);
  return { dir, edit, sums };
}

const broken: [string, RegExp, (c: ReturnType<typeof copy>) => void][] = [
  ["an edited file", /^0000_init: the file does not match/, ({ dir }) => appendFileSync(join(dir, `${FIRST}.sql`), "-- x\n")],
  ["an older date", /^9998_second: "when" is not larger/, ({ edit }) => edit((e) => { e[e.length - 1].when = e[0].when - 1; })],
  ["the same date", /^9998_second: "when" is not larger/, ({ edit }) => edit((e) => { e[e.length - 1].when = e[e.length - 2].when; })],
  ["a file the journal does not know", /^9998_second\.sql is not in the journal/, ({ edit }) => edit((e) => e.pop())],
  ["a journal entry without its file", /^9999_gone is in the journal/, ({ edit }) => edit((e) => e.push({ tag: "9999_gone", when: e[e.length - 1].when + 1 }))],
  ["a missing checksum", /^9998_second: no line in checksums/, ({ sums }) => sums((s) => { delete s["9998_second"]; })],
  ["a checksum without its file", /^9999_gone: checksums\.json has a line/, ({ sums }) => sums((s) => { s["9999_gone"] = "0"; })],
];
for (const [name, message, breakIt] of broken)
  test(`found: ${name}`, (t) => {
    const c = copy(t);
    breakIt(c);
    const found = problems(c.dir);
    assert.equal(found.length, 1, found.join("; "));
    assert.match(found[0], message);
  });

test("db:checksum adds a new file, and refuses an edited or removed one", (t) => {
  const { dir } = copy(t);
  writeFileSync(join(dir, "9999_third.sql"), "select 2;\n");
  assert.deepEqual(update(dir).added, ["9999_third"]);
  const before = readChecksums(dir)[FIRST];
  appendFileSync(join(dir, `${FIRST}.sql`), "-- x\n");
  rmSync(join(dir, "9998_second.sql"));
  const r = update(dir);
  assert.equal(r.problems.length, 2);
  assert.equal(r.sums[FIRST], before);
});
