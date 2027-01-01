/** The guide (README.md, CONTRIBUTING.md, docs/) must match the repository: links, commands, variables, the Kubernetes manifest. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";

const tracked = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" }).split("\0").filter((f) => f && existsSync(f));
const docs = tracked.filter((f) => f === "README.md" || f === "CONTRIBUTING.md" || /^docs\/.*\.md$/.test(f));
const text = (f: string) => readFileSync(f, "utf8");
/** What the program is made of: everything that is not documentation or a test. */
const code = tracked
  .filter((f) => !docs.includes(f) && !/\.test\.ts$|^test\/|package-lock\.json$|\.(png|ico|woff2?)$/.test(f))
  .map(text)
  .join("\n");

test("the guide exists", () => {
  for (const f of ["README.md", "docs/own-postgres.md", "docs/postgres-upgrade.md", "docs/https.md", "docs/kubernetes.md"]) assert.ok(docs.includes(f), f);
});

test("relative links point to files that exist", () => {
  const bad: string[] = [];
  for (const f of docs) {
    for (const m of text(f).matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1].split("#")[0];
      if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
      if (!existsSync(join(dirname(f), target))) bad.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("every torca-webos command in the docs exists in the code", () => {
  const known = new Set([...text("scripts/torca-webos.ts").matchAll(/cmd === "([\w-]+)"/g)].map((m) => m[1]));
  assert.ok(known.has("setup-code") && known.has("backup") && known.has("restore"));
  const used = new Set<string>();
  for (const f of docs)
    for (const m of text(f).matchAll(/(?:\bweb |`|^|scripts\/)torca-webos(?:\.ts)? +([a-z][\w-]*)/gm)) used.add(m[1]);
  const table = text("README.md").split("## Commands")[1]?.split(/^## /m)[0] ?? "";
  const rows = [...table.matchAll(/^\| `([a-z][\w-]*)/gm)].map((m) => m[1]);
  assert.ok(rows.length >= 5, "the table of commands in README.md");
  for (const r of rows) used.add(r);
  assert.ok(used.size >= 4, [...used].join());
  assert.deepEqual([...used].filter((c) => !known.has(c)), []);
});

test("every environment variable in the docs exists in the code", () => {
  const used = new Set<string>();
  for (const f of docs) {
    const t = text(f);
    for (const m of t.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) used.add(m[0]);
    for (const m of t.matchAll(/^\| `([A-Z]{4,})`/gm)) used.add(m[1]);
  }
  // words of the docs that are not variables
  for (const w of ["SHA256SUMS", "CREATE_EXTENSION"]) used.delete(w);
  assert.ok(used.has("DATABASE_URL") && used.has("TORCA_WEB_URL"));
  assert.deepEqual([...used].filter((v) => !code.includes(v)), []);
});

test("every variable the app reads is described in docs/own-postgres.md", () => {
  const read = new Set(tracked.filter((f) => /^(src|scripts)\/.*\.tsx?$/.test(f) && !/\.test\.ts$/.test(f)).flatMap((f) => [...text(f).matchAll(/(?:process\.)?env\.([A-Z][A-Z0-9_]+)/g)].map((m) => m[1])));
  read.delete("HOSTNAME"); // set by the app for Next.js
  read.delete("NODE_ENV");
  read.delete("NEXT_TELEMETRY_DISABLED");
  assert.ok(read.has("DATABASE_URL"));
  const doc = text("docs/own-postgres.md");
  assert.deepEqual([...read].filter((v) => !doc.includes(`\`${v}\``)), []);
});

test("the Kubernetes manifest sets every required variable", () => {
  const md = text("docs/kubernetes.md");
  const yaml = md.match(/```yaml\n([\s\S]*?)```/)?.[1] ?? "";
  assert.ok(yaml, "no manifest");
  const docsOf = yaml.split(/^---$/m);
  const kinds = docsOf.map((d) => d.match(/^kind: (\w+)/m)?.[1]);
  assert.deepEqual(kinds, ["Secret", "Deployment", "Service"]);
  const [secret, deployment, service] = docsOf;
  assert.match(deployment, /^  replicas: 1$/m);
  const env = deployment.split(/^\s+env:$/m)[1]?.split(/^\s+(?:startup|readiness)Probe:/m)[0] ?? "";
  const set = new Set([...env.matchAll(/- name: ([A-Z_]+)/g)].map((m) => m[1]));
  // DATABASE_URL: the app refuses to start without it. The keys: the pod keeps no disk for them. TORCA_WEB_URL: cookies and links.
  for (const v of ["DATABASE_URL", "TORCA_WEB_URL", "AUTH_SECRET", "TOKEN_HMAC_KEY", "REQUEST_SIGNING_KEY"]) assert.ok(set.has(v), `${v} is not set`);
  const given = new Set([...secret.matchAll(/^  ([A-Z_]+):/gm)].map((m) => m[1]));
  for (const m of env.matchAll(/secretKeyRef:\n\s+name: (\S+)\n\s+key: (\S+)/g)) {
    assert.ok(given.has(m[2]), `the Secret has no ${m[2]}`);
    assert.equal(m[1], secret.match(/^  name: (\S+)/m)?.[1]);
  }
  const port = deployment.match(/containerPort: (\d+)/)?.[1];
  assert.equal(port, "3310");
  assert.match(service, new RegExp(`targetPort: ${port}`));
  assert.match(deployment, /path: \/healthz/);
});
