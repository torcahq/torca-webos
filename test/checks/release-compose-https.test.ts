/** The optional https compose file: Caddy in front of web, and a clear stop when the domain is missing. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const base = "release/compose.yml";
const file = "release/compose.https.yml";
const text = readFileSync(file, "utf8");
const service = (src: string, name: string) => src.match(new RegExp(`^  ${name}:\\n((?:    .*\\n|\\n)+)`, "m"))?.[1] ?? "";

test("caddy uses a pinned major, its own command and volume, and rotates logs", () => {
  const caddy = service(text, "caddy");
  assert.match(caddy, /image: caddy:\d+$/m);
  assert.match(caddy, /command: caddy reverse-proxy --from \$\{TORCA_DOMAIN:\?[^}]+\} --to web:3310$/m);
  assert.ok(caddy.includes('"80:80"') && caddy.includes('"443:443"'));
  assert.match(caddy, /- caddy:\/data$/m);
  assert.match(caddy, /max-size: 10m/);
  assert.match(caddy, /max-file: "3"/);
  assert.match(text, /^volumes:\n {2}caddy:$/m);
});

test("web gets an https address and a missing domain stops with a message", () => {
  assert.match(service(text, "web"), /TORCA_WEB_URL: https:\/\/\$\{TORCA_DOMAIN:\?Set TORCA_DOMAIN[^}]*\}$/m);
});

function dockerWorks() {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

test("docker compose config works with the domain and fails without it", { skip: !dockerWorks() && "Docker is not available" }, () => {
  const run = (domain?: string) => {
    const env = { ...process.env };
    delete env.TORCA_DOMAIN;
    delete env.TORCA_WEB_URL;
    if (domain) env.TORCA_DOMAIN = domain;
    return execFileSync("docker", ["compose", "-f", base, "-f", file, "config"], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] });
  };
  const out = run("torca.example.com");
  assert.match(out, /TORCA_WEB_URL: https:\/\/torca\.example\.com/);
  assert.match(out, /--from/);
  assert.throws(() => run(), (e: { stderr?: string }) => /Set TORCA_DOMAIN in \.env/.test(String(e.stderr)));
});
