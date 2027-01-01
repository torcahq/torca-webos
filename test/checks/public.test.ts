/** This repository is public: nothing in it may name a person, a private machine or a key. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const ALLOWED = /@(([\w-]+\.)*example\.(com|org|net)|users\.noreply\.github\.com)$|^(git|tok3n)@github\.com$|^hello@torcahq\.com$|\.(invalid|local|test)$/i;
/** GitHub tokens, Anthropic keys (they hold hyphens), private keys. */
const KEYS = /\b(?:gh[opsur]_\w{16,}|github_pat_\w{16,}|sk-ant-[\w-]{16,})|-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" })
  .split("\0")
  .filter((f) => f && !/(^|\/)package-lock\.json$|\.(png|ico|woff2?)$/.test(f));

test("no e-mail addresses, private network addresses or keys in tracked files", () => {
  const found: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, "utf8");
    for (const m of text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)*\.[a-z]{2,}\b/gi) ?? []) if (!ALLOWED.test(m)) found.push(`${f}: ${m}`);
    for (const m of text.match(/\b(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])|192\.168|10\.\d{1,3})\.\d{1,3}(\.\d{1,3})?\b/g) ?? []) if (m.split(".").length === 4) found.push(`${f}: ${m}`);
    for (const m of text.match(KEYS) ?? []) found.push(`${f}: ${m.slice(0, 12)}…`);
  }
  assert.deepEqual(found, []);
});

test("the key pattern knows the real shapes", () => {
  const body = "aB3-dE5_".repeat(6); // joined at run time, so this file does not trip its own check
  for (const k of [["sk-ant", "api03", body].join("-"), ["ghp", "a1".repeat(18)].join("_"), ["ghs", "a1".repeat(18)].join("_"), ["github", "pat", "a1".repeat(20)].join("_"), ["-----BEGIN", "OPENSSH PRIVATE KEY-----"].join(" ")])
    assert.ok(k.match(KEYS), k.slice(0, 8));
  assert.equal("sk-ant-short ghp_short".match(KEYS), null);
});

test("the sample data is invented: example addresses only, no repository or ticket of a real project", () => {
  const found: string[] = [];
  for (const f of files.filter((f) => f.startsWith("src/fixtures/"))) {
    const text = readFileSync(f, "utf8");
    for (const m of text.match(/https?:\/\/[^\s"'`)\\]+/g) ?? []) {
      const host = new URL(m).hostname;
      const repo = /^https:\/\/github\.com\/(acme|example-org)\//.test(m);
      if (!repo && !/(^|\.)example\.(com|org|net)$|^192\.0\.2\.\d+$|^(localhost|127\.0\.0\.1)$/.test(host)) found.push(`${f}: ${m}`);
    }
    for (const m of text.match(/torcahq\/|\/home\/\w+|\/Users\/\w+|\b[A-Z]+\d*-[A-Z]\d*-\d{3}\b|\b[MR]\d-[A-Z]+\d*\b/g) ?? []) found.push(`${f}: ${m}`);
  }
  assert.deepEqual(found, []);
});
