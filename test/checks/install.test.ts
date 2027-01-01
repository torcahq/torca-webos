/** release/install.sh, run with a fake docker in a temporary folder, with sh and bash. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const script = join(import.meta.dirname, "../../release/install.sh");
const LINK = "http://localhost:3310/setup#code=ABCD-EFGH-JKLM";
const COMPOSE = "services:\n  web:\n    image: example\n";

// Only these tools are visible to the script, so the real docker never is.
const TOOLS = ["sh", "bash", "curl", "awk", "sed", "tail", "mktemp", "rm", "mv", "mkdir", "cat", "sha256sum", "shasum", "dirname", "head", "tr", "sleep"];
const FAKE_DOCKER = `#!/bin/sh
echo "$*" >>"$FAKE_LOG"
case "$1 $2" in
  "compose version") [ "\${FAKE_COMPOSE:-ok}" = ok ] ;;
  "compose up") exit "\${FAKE_UP_EXIT:-0}" ;;
  "compose exec") [ "\${FAKE_SETUP_EXIT:-0}" = 0 ] && echo "${LINK}" || { echo "boom" >&2; exit "$FAKE_SETUP_EXIT"; } ;;
  "info "*|"info ") [ "\${FAKE_INFO:-ok}" = ok ] ;;
esac
`;

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const p = (s.address() as { port: number }).port;
      s.close(() => resolve(p));
    });
  });
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "torca-install-test-"));
  const tools = join(root, "tools");
  const fake = join(root, "fake");
  const from = join(root, "from");
  mkdirSync(tools); mkdirSync(fake); mkdirSync(from);
  for (const t of TOOLS) {
    for (const d of ["/usr/bin", "/bin"]) if (existsSync(join(d, t))) { symlinkSync(join(d, t), join(tools, t)); break; }
  }
  writeFileSync(join(fake, "docker"), FAKE_DOCKER);
  chmodSync(join(fake, "docker"), 0o755);
  writeFileSync(join(from, "compose.yml"), COMPOSE);
  writeFileSync(join(from, "SHA256SUMS"), `${createHash("sha256").update(COMPOSE).digest("hex")}  compose.yml\n`);
  const home = join(root, "home");
  mkdirSync(home);
  return { root, tools, fake, from, home, dir: join(root, "work", "torca-webos"), log: join(root, "docker.log") };
}

type Env = ReturnType<typeof setup>;
function run(shell: string, e: Env, extra: Record<string, string> = {}, opts: { docker?: boolean; file?: string } = {}) {
  const path = `${opts.docker === false ? "" : `${e.fake}:`}${e.tools}`;
  return spawnSync(shell, [opts.file ?? script], {
    encoding: "utf8",
    env: { PATH: path, HOME: e.home, TMPDIR: e.root, TORCA_WEBOS_DIR: e.dir, TORCA_WEBOS_FROM: `file://${e.from}`, FAKE_LOG: e.log, ...extra } as unknown as NodeJS.ProcessEnv,
    timeout: 30000,
  });
}
const lines = (s: string) => s.split("\n").filter(Boolean);
/** Nothing of ours is left in the temporary folder (no install folder, no temp downloads). */
const noLeftovers = (e: Env) => {
  assert.equal(existsSync(e.dir), false);
  assert.deepEqual(readdirSync(e.root).filter((n) => n.startsWith("torca-webos.")), []);
  assert.deepEqual(readdirSync(e.home), []);
};

for (const shell of ["sh", "bash"]) {
  test(`install.sh (${shell}): fresh install, then a second run`, async () => {
    const e = setup();
    const port = String(await freePort());
    try {
      const r = run(shell, e, { TORCA_WEBOS_PORT: port });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(lines(r.stdout).at(-1), LINK);
      for (const l of lines(r.stdout).slice(0, -1)) assert.match(l, /^torca: /);
      assert.match(r.stdout, /torca: open this link to create the admin account \(it holds the one-time setup code\):\n/);
      assert.equal(readFileSync(join(e.dir, "compose.yml"), "utf8"), COMPOSE);
      assert.equal(readFileSync(join(e.dir, ".env"), "utf8"), `PORT=${port}\n`);
      assert.match(readFileSync(e.log, "utf8"), /compose up -d --wait/);

      // Second run: nothing is downloaded again, and the port is read back from .env.
      rmSync(join(e.from, "compose.yml"));
      const r2 = run(shell, e, { FAKE_SETUP_EXIT: "3" });
      assert.equal(r2.status, 0, r2.stderr);
      assert.match(r2.stdout, /torca: already installed/);
      assert.ok(r2.stdout.includes(`localhost:${port}`), r2.stdout);
      assert.equal(readFileSync(join(e.dir, ".env"), "utf8"), `PORT=${port}\n`);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): second run reads another port back`, () => {
    const e = setup();
    try {
      mkdirSync(e.dir, { recursive: true });
      writeFileSync(join(e.dir, "compose.yml"), COMPOSE);
      writeFileSync(join(e.dir, ".env"), "PORT=3400\n");
      const r = run(shell, e, { FAKE_SETUP_EXIT: "0" });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(lines(r.stdout).at(-1), LINK);
      const r3 = run(shell, e, { FAKE_SETUP_EXIT: "3" });
      assert.ok(r3.stdout.includes("localhost:3400"), r3.stdout);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): docker missing, compose missing, docker not answering`, () => {
    const e = setup();
    try {
      for (const [extra, opts, text] of [
        [{}, { docker: false }, /Docker is not installed/],
        [{ FAKE_COMPOSE: "no" }, {}, /docker compose/],
        [{ FAKE_INFO: "no" }, {}, /does not answer/],
      ] as const) {
        const r = run(shell, e, extra, opts);
        assert.equal(r.status, 1);
        assert.match(r.stderr, text);
        assert.match(r.stderr, /^torca: /);
        noLeftovers(e);
      }
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): port in use`, async () => {
    const e = setup();
    const server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    try {
      const r = run(shell, e, { TORCA_WEBOS_PORT: String(port) });
      assert.equal(r.status, 1);
      assert.ok(r.stderr.includes(`curl -fsSL https://torcahq.com/webos/install.sh | TORCA_WEBOS_PORT=${port + 1} sh`), r.stderr);
      noLeftovers(e);
    } finally { server.close(); rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): a proxy does not make a free port look used`, async () => {
    const e = setup();
    const proxy = createServer(); // takes the connection, as a proxy does
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    try {
      const address = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
      const r = run(shell, e, { TORCA_WEBOS_PORT: String(await freePort()), http_proxy: address, all_proxy: address });
      assert.equal(r.status, 0, r.stderr);
      assert.equal(lines(r.stdout).at(-1), LINK);
    } finally { proxy.close(); rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): a port that is none`, () => {
    const e = setup();
    try {
      for (const port of ["abc", "0", "65536", "3310x", "999999"]) {
        const r = run(shell, e, { TORCA_WEBOS_PORT: port });
        assert.equal(r.status, 1);
        assert.match(r.stderr, /must be a number from 1 to 65535/);
        noLeftovers(e);
      }
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): a failed start says how to see the log`, async () => {
    const e = setup();
    try {
      const r = run(shell, e, { TORCA_WEBOS_PORT: String(await freePort()), FAKE_UP_EXIT: "1" });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /did not start\. See why with: cd .* && docker compose logs/);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): failed download and wrong checksum leave nothing`, async () => {
    const e = setup();
    const port = String(await freePort());
    try {
      rmSync(join(e.from, "SHA256SUMS"));
      let r = run(shell, e, { TORCA_WEBOS_PORT: port });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /download failed/);
      noLeftovers(e);
      assert.equal(existsSync(e.log) && /compose up/.test(readFileSync(e.log, "utf8")), false);

      writeFileSync(join(e.from, "SHA256SUMS"), `${"0".repeat(64)}  compose.yml\n`);
      r = run(shell, e, { TORCA_WEBOS_PORT: port });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /checksum/);
      noLeftovers(e);
      assert.equal(existsSync(e.log) && /compose up/.test(readFileSync(e.log, "utf8")), false);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): setup-code exit 3 is "already set up", any other failure is not`, async () => {
    const e = setup();
    const port = String(await freePort());
    try {
      let r = run(shell, e, { TORCA_WEBOS_PORT: port, FAKE_SETUP_EXIT: "3" });
      assert.equal(r.status, 0);
      assert.match(r.stdout, /torca: it is already set up\. Sign in at http:\/\/localhost:/);
      r = run(shell, e, { FAKE_SETUP_EXIT: "1" });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /boom/);
      assert.doesNotMatch(r.stdout + r.stderr, /already set up/);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });

  test(`install.sh (${shell}): the first 20 lines alone run nothing`, () => {
    const e = setup();
    try {
      const cut = join(e.root, "cut.sh");
      writeFileSync(cut, readFileSync(script, "utf8").split("\n").slice(0, 20).join("\n") + "\n");
      run(shell, e, {}, { file: cut });
      assert.equal(existsSync(e.log), false);
      noLeftovers(e);
    } finally { rmSync(e.root, { recursive: true, force: true }); }
  });
}
