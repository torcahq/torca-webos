/** The compose file people download: one image, Postgres inside, nothing published but the web port. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const file = "release/compose.yml";
const text = readFileSync(file, "utf8");
const repoText = readFileSync("docker-compose.yml", "utf8");
/** The lines of one service block. */
const service = (src: string, name: string) => src.match(new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, "m"))?.[1] ?? "";

test("web uses the published image and binds to this machine only", () => {
  const web = service(text, "web");
  assert.match(web, /image: ghcr\.io\/torcahq\/torca-webos:1$/m);
  assert.ok(web.includes('"127.0.0.1:${PORT:-3310}:3310"'));
  const ports = web.match(/^\s+- "[^"]*:\d+"$/gm) ?? [];
  assert.ok(ports.length > 0 && ports.every((p) => p.includes('"127.0.0.1:')));
  assert.match(web, /healthcheck:/);
});

test("db is pinned to Postgres 18 and has no published port", () => {
  const db = service(text, "db");
  assert.match(db, /image: postgres:18-alpine$/m);
  assert.doesNotMatch(db, /^\s+ports:/m);
});

test("the address follows PORT, in both compose files", () => {
  const want = "TORCA_WEB_URL: ${TORCA_WEB_URL:-http://localhost:${PORT:-3310}}";
  assert.ok(text.includes(want));
  assert.ok(repoText.includes(want));
  assert.match(text, /^name: torca-webos$/m);
});

function dockerWorks() {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("docker compose config accepts the file, with and without PORT", { skip: !dockerWorks() && "Docker is not available" }, () => {
  const run = (PORT?: string) => {
    const env = { ...process.env };
    delete env.PORT;
    delete env.TORCA_WEB_URL;
    if (PORT) env.PORT = PORT;
    return execFileSync("docker", ["compose", "-f", file, "config"], { encoding: "utf8", env });
  };
  const a = run();
  assert.match(a, /TORCA_WEB_URL: http:\/\/localhost:3310/);
  assert.match(a, /published: "3310"/);
  const b = run("4000");
  assert.match(b, /TORCA_WEB_URL: http:\/\/localhost:4000/);
  assert.match(b, /published: "4000"/);
});
