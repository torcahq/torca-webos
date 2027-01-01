import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { connectCommand } from "./connect-command.ts";

test("localhost becomes 127.0.0.1 and keeps the port", () => {
  const c = connectCommand("http://localhost:3310");
  assert.equal(c.address, "http://127.0.0.1:3310");
  assert.equal(c.command, "torca web connect --url http://127.0.0.1:3310 --token -");
  assert.ok(c.local && c.reachable);
});

test("127.0.0.1 stays, another port is kept, no port gives none", () => {
  assert.equal(connectCommand("http://127.0.0.1:8080").address, "http://127.0.0.1:8080");
  assert.equal(connectCommand("http://localhost:4000").address, "http://127.0.0.1:4000");
  assert.equal(connectCommand("http://localhost").address, "http://127.0.0.1");
});

test("https is used as it is and is not local", () => {
  const c = connectCommand("https://torca.example.org");
  assert.equal(c.address, "https://torca.example.org");
  assert.ok(!c.local && c.reachable);
});

test("plain http to another machine is refused", () => {
  const c = connectCommand("http://192.0.2.7:3310");
  assert.ok(!c.local && !c.reachable);
});

test("the script form reads the token from standard input", () => {
  assert.equal(
    connectCommand("https://torca.example.org").scriptCommand,
    `printf '%s\\n' "$TOKEN" | torca web connect --url https://torca.example.org --token - --accept tickets --share tickets,logs`,
  );
});

test("no command holds a token", () => {
  const token = "abcDEF123_-xyz";
  for (const o of ["http://localhost:3310", "https://a.example.org", "http://192.0.2.7"]) {
    const c = connectCommand(o);
    assert.ok(!c.command.includes(token) && !c.scriptCommand.includes(token));
    assert.ok(!c.command.includes("<<<") && !c.scriptCommand.includes("<<<"));
  }
});

test("no <<< and no torca cloud in the app's text, apart from the version note", () => {
  const files: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(n) && !/\.test\.ts$/.test(n)) files.push(p);
    }
  };
  walk("src");
  for (const f of files) {
    const text = readFileSync(f, "utf8").replace(/Older versions call it (<code>)?`?torca cloud`?(<\/code>)?\./g, "");
    assert.ok(!text.includes("<<<"), `${f} has <<<`);
    assert.ok(!/torca cloud/.test(text), `${f} has torca cloud`);
  }
});
