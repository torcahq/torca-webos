/** The backup's tar reader and writer: what it takes, and what it refuses. No database needed. */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";

import { readTar, TarError, writeTar, type TarFile } from "../../scripts/tar.ts";

const NAMES = ["a.txt", "b.txt"];
const make = async (files: TarFile[]) => {
  const out = new PassThrough();
  const parts: Buffer[] = [];
  out.on("data", (d) => parts.push(d));
  await writeTar(out, files);
  out.end();
  return Buffer.concat(parts);
};
const folder = () => mkdtempSync(join(tmpdir(), "tar-test-"));

test("what it writes, it reads back (and GNU tar reads it too)", async () => {
  const big = Buffer.alloc(1300, "x");
  const tar = await make([{ name: "a.txt", data: Buffer.from("hello") }, { name: "b.txt", data: big }]);
  const d = folder();
  assert.deepEqual(await readTar(Readable.from([tar.subarray(0, 700), tar.subarray(700)]), NAMES, (n) => join(d, n)), NAMES);
  assert.equal(readFileSync(join(d, "a.txt"), "utf8"), "hello");
  assert.ok(readFileSync(join(d, "b.txt")).equals(big));
  const file = join(d, "t.tar");
  writeFileSync(file, tar);
  const t = spawnSync("tar", ["-tf", file], { encoding: "utf8" });
  if (!t.error) assert.equal(t.stdout, "a.txt\nb.txt\n");
  rmSync(d, { recursive: true });
});

for (const [why, name] of [["a path that goes up", "../x"], ["a path in a folder", "sub/a.txt"], ["a full path", "/etc/passwd"], ["a name that is not allowed", "other.txt"]] as const)
  test(`refuses ${why}`, async () => {
    const d = folder();
    await assert.rejects(readTar(Readable.from([await make([{ name, data: Buffer.from("x") }])]), NAMES, (n) => join(d, n)), TarError);
    assert.deepEqual(readdirSync(d), []);
    assert.equal(existsSync(join(d, "..", "x")), false);
  });

test("refuses a link, a repeated name, a cut-off file and a file that is not a tar", async () => {
  const d = folder();
  const link = await make([{ name: "a.txt", data: Buffer.alloc(0) }]);
  link[156] = "2".charCodeAt(0); // a symbolic link
  let sum = 0;
  link.fill(0x20, 148, 156);
  for (let i = 0; i < 512; i++) sum += link[i];
  link.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
  await assert.rejects(readTar(Readable.from([link]), NAMES, (n) => join(d, n)), /not a plain file/);
  const twice = await make([{ name: "a.txt", data: Buffer.from("1") }, { name: "a.txt", data: Buffer.from("2") }]);
  await assert.rejects(readTar(Readable.from([twice]), NAMES, (n) => join(d, n)), /twice/);
  const cut = (await make([{ name: "b.txt", data: Buffer.alloc(2000) }])).subarray(0, 1000);
  await assert.rejects(readTar(Readable.from([cut]), NAMES, (n) => join(d, n)), /too early/);
  await assert.rejects(readTar(Readable.from([Buffer.from("this is not a tar file".repeat(50))]), NAMES, (n) => join(d, n)), /not a backup/);
  await assert.rejects(readTar(Readable.from([await make([{ name: "a.txt", data: Buffer.alloc(100) }])]), NAMES, (n) => join(d, n), () => 10), /too big/);
});

test("the restore script loses only the one setting that Postgres 15 and 16 refuse", async () => {
  const { filtered } = await import("../../scripts/backup.ts");
  const d = folder();
  const file = join(d, "in.sql");
  // the header as pg_restore 18 and 19 write it
  const script = "--\n-- PostgreSQL database dump\n--\n\n\\restrict U2J8abc\n\n-- Dumped from database version 18.7\n-- Dumped by pg_dump version 19.1\n\nSET statement_timeout = 0;\nSET transaction_timeout = 0;\nSET lock_timeout = 0;\nSELECT 1;\nCOPY t FROM stdin;\nSET transaction_timeout = 0;\n\\.\n";
  writeFileSync(file, script);
  const sink = new PassThrough();
  const parts: Buffer[] = [];
  sink.on("data", (x) => parts.push(x));
  await filtered(file, sink);
  assert.equal(Buffer.concat(parts).toString(), script.replace("SET transaction_timeout = 0;\nSET lock", "SET lock"));
});
