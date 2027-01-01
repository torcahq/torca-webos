import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { dropLeftOver, keepSetupCode, newCode, readKeptCode, removeSetupCodeFile, setupLink } from "./setup-code.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "setup-code-"));
const SHAPE = /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/;

test("a new code is made, written with mode 0600, and no temporary file is left", () => {
  const dir = tmp();
  const code = keepSetupCode(dir, {});
  assert.match(code, SHAPE);
  assert.equal(readFileSync(join(dir, "setup-code"), "utf8").trim(), code);
  assert.equal(statSync(join(dir, "setup-code")).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(dir), ["setup-code"]);
});

test("the next start reuses the kept code", () => {
  const dir = tmp();
  assert.equal(keepSetupCode(dir, {}), keepSetupCode(dir, {}));
});

test("a file that is not a code is replaced", () => {
  const dir = tmp();
  writeFileSync(join(dir, "setup-code"), "junk\n");
  assert.equal(readKeptCode(dir), null);
  assert.match(keepSetupCode(dir, {}), SHAPE);
});

test("the operator's own code wins and is not written", () => {
  const dir = tmp();
  assert.equal(keepSetupCode(dir, { TORCA_SETUP_CODE: "my-own-code" }), "my-own-code");
  assert.equal(existsSync(join(dir, "setup-code")), false);
});

test("deleting: the file goes, a missing file is fine, a failure is returned and not thrown", () => {
  const dir = tmp();
  keepSetupCode(dir, {});
  assert.equal(dropLeftOver(dir), null);
  assert.equal(existsSync(join(dir, "setup-code")), false);
  assert.equal(removeSetupCodeFile(dir), null);
});

test("the link holds the code in the fragment, never in a query", () => {
  process.env.TORCA_WEB_URL = "https://torca.example.com/";
  const link = setupLink("ABCD-EFGH-JKLM");
  assert.equal(link, "https://torca.example.com/setup#code=ABCD-EFGH-JKLM");
  assert.ok(!link.includes("?"));
  delete process.env.TORCA_WEB_URL;
  assert.match(newCode(), SHAPE);
});

test("the app and the command at the same moment agree on one code", async () => {
  const script = `
    const { keepSetupCode } = await import(${JSON.stringify(new URL("./setup-code.ts", import.meta.url).href)});
    const [at, ...dirs] = process.argv.slice(1);
    while (Date.now() < Number(at)) {}
    console.log(dirs.map((d) => keepSetupCode(d, {})).join(" "));`;
  const dirs = Array.from({ length: 60 }, tmp);
  const at = String(Date.now() + 700);
  const runs = await Promise.all(
    Array.from({ length: 3 }, () => new Promise<string>((resolve, reject) => {
      const p = spawn(process.execPath, ["--input-type=module", "-e", script, at, ...dirs], { stdio: ["ignore", "pipe", "inherit"] });
      let out = "";
      p.stdout.on("data", (b) => (out += b));
      p.on("close", (c) => (c ? reject(new Error(`exit ${c}`)) : resolve(out.trim())));
    })),
  );
  assert.deepEqual(new Set(runs), new Set([dirs.map(readKeptCode).join(" ")]));
  for (const d of dirs) assert.deepEqual(readdirSync(d), ["setup-code"]);
});

test("an operator's code with special characters survives the link", () => {
  const own = "a&b+c%d#e f";
  assert.equal(new URLSearchParams(new URL(setupLink(own)).hash.slice(1)).get("code"), own);
});
