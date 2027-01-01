/**
 * What a new user does, on the real image: runs the install script, opens its link, makes the admin, connects a Bridge (the
 * made-up one of test/demo), sees its tickets; then installs again and checks that nothing was lost.
 * `TORCA_WEBOS_FROM=file:///folder node test/release/smoke.ts`. Needs Docker and playwright. It uses the compose project
 * `torca-webos`, so it refuses to run where that exists, and removes what it made.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// only the release workflow installs it, so the type check does not know it
const { chromium } = await import("playwright" as string);

const PORT = process.env.SMOKE_PORT ?? "3377";
const TICKET = "Add CSV export to the invoice list"; // in test/demo/push.ts
const volumes = execFileSync("docker", ["volume", "ls", "-q", "--filter", "label=com.docker.compose.project=torca-webos"], { encoding: "utf8" }).trim();
assert.equal(volumes, "", "this machine already has a torca webOS installation: not touching it");

const parent = mkdtempSync(join(tmpdir(), "webos-smoke-"));
const dir = join(parent, "app");
const install = () => {
  const r = spawnSync("sh", ["release/install.sh"], { env: { ...process.env, TORCA_WEBOS_DIR: dir, TORCA_WEBOS_PORT: PORT }, encoding: "utf8", timeout: 300_000 });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout.trim().split("\n").at(-1) ?? "";
};
const step = (s: string) => console.log(`ok: ${s}`);

const browser = await chromium.launch();
try {
  const link = install();
  assert.match(link, new RegExp(`^http://localhost:${PORT}/setup#code=[A-Z0-9-]{14}$`));
  assert.equal(install(), link, "a second run prints the same link");
  step("installed, twice, with one link");

  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.goto(link);
  await page.getByLabel("User ID").fill("admin");
  await page.getByLabel("Password", { exact: true }).fill("smoke-test-password");
  await page.getByRole("button", { name: "Create admin account" }).click();
  await page.waitForURL("**/setup/address");
  step("made the admin from the link");

  const go = (name: string | RegExp) => page.getByRole("link", { name }).or(page.getByRole("button", { name })).first().click();
  await go("Continue");
  await page.waitForURL("**/setup/connect");
  await page.getByText("Yes", { exact: true }).click();
  await page.getByLabel(/name/i).first().fill("main");
  await go(/make its token/i);
  const token = await page.locator("#new-token").inputValue();
  assert.match(token, /^torca_/);
  await go("Continue");
  await page.waitForURL("**/setup/wait**");
  execFileSync("node", ["test/demo/push.ts", `http://127.0.0.1:${PORT}`, token, "--once"], { stdio: "inherit" });
  await page.waitForURL(`http://localhost:${PORT}/`);
  await page.goto(`http://localhost:${PORT}/tickets`);
  await page.getByText(TICKET).first().waitFor();
  step("connected a Bridge, and its tickets show");

  assert.ok(!install().includes("#code="), "set up already: no link any more");
  await page.reload();
  await page.getByText(TICKET).first().waitFor();
  step("installing again kept the data and the session");
} catch (e) {
  spawnSync("docker", ["compose", "logs", "--tail", "60"], { cwd: dir, stdio: "inherit" });
  throw e;
} finally {
  await browser.close();
  spawnSync("docker", ["compose", "down", "--volumes"], { cwd: dir, stdio: "inherit" });
  rmSync(parent, { recursive: true, force: true });
}
