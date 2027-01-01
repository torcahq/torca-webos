import assert from "node:assert/strict";
import { test } from "node:test";

import { findHost, setId } from "./format.ts";
import { clean, cliVersion, factsOf, hostWhy, loadOf, NO_FACTS, NO_LOAD, OFFLINE_AFTER_S, offlineNow, originOf, reportAgeNow, settingsOf, slotsMaxOf, pauseFor, type WhyInput } from "./host-load.ts";

const pauseOk = { name: "pause", ok: true, detail: null };
const base = (more: Partial<WhyInput> = {}): WhyInput => ({
  stale: false, draining: false, accepting: true, slotsUsed: 2, slotsLimit: 8, reportAgeS: 5, guards: [pauseOk], load: { ...NO_LOAD, slots_max: 8 }, settings: null, ...more,
});

test("load: a record from before the fields existed is all not-reported", () => {
  assert.deepEqual(loadOf({ host: "w1", accepting: true }), NO_LOAD);
  assert.deepEqual(loadOf(null), NO_LOAD);
  assert.deepEqual(loadOf("text"), NO_LOAD);
});

test("load: values are taken as sent, and out-of-range ones are not guessed", () => {
  assert.deepEqual(loadOf({ cpu_pct: 12.5, mem_pct: 41, memory_free_gb: 37.8, memory_total_gb: 64, busy: false, busy_reason: null, slots_max: 16 }), {
    cpu_pct: 12.5, mem_pct: 41, memory_free_gb: 37.8, memory_total_gb: 64, busy: false, busy_reason: null, slots_max: 16,
  });
  const bad = loadOf({ cpu_pct: 140, mem_pct: -1, memory_free_gb: "9", memory_total_gb: NaN, busy: "yes", busy_reason: 5, slots_max: 2.5 });
  assert.deepEqual(bad, NO_LOAD);
});

test("strings from a worker lose control and direction characters and are cut", () => {
  assert.equal(clean("a\u0000b‮c\nd"), "a b c d");
  assert.equal(clean("   "), null);
  assert.equal(clean(7), null);
  assert.equal(clean("x".repeat(100), 10), "xxxxxxxxx…");
  assert.equal(loadOf({ busy: true, busy_reason: `CPU 80 %‮${"y".repeat(200)}` }).busy_reason?.length, 64);
  // markup stays text: it is shown by React, which escapes it
  assert.equal(clean("<img src=x onerror=alert(1)>"), "<img src=x onerror=alert(1)>");
});

test("settings: absent when the Bridge does not send them, or when limit is not valid", () => {
  assert.equal(settingsOf({ host: "w1" }), null);
  assert.equal(settingsOf({ settings: null }), null);
  assert.equal(settingsOf({ settings: [] }), null);
  assert.equal(settingsOf({ settings: { limit: 0 } }), null);
  assert.equal(settingsOf({ settings: { slots_mode: "auto" } }), null);
});

test("settings: present with only limit keeps every other slot empty", () => {
  assert.deepEqual(settingsOf({ settings: { limit: 4 } }), {
    limit: 4, slots_mode: null, busy_above_pct: null, resume_below_pct: null, min_free_disk_gb: null, min_free_ram_gb: null,
    start_step: null, start_settle_s: null, capabilities: [], allowed_repos: [], from_file: [],
  });
  const s = settingsOf({ settings: { limit: 16, slots_mode: "", busy_above_pct: 70, capabilities: ["claude", 3, "git"], allowed_repos: ["o/r"], from_file: ["limit"] } });
  assert.equal(s?.slots_mode, null, "an empty mode is not a value");
  assert.deepEqual(s?.capabilities, ["claude", "git"]);
});

test("settings: where a value comes from is host.toml only when its name is in from_file", () => {
  const s = settingsOf({ settings: { limit: 16, from_file: ["limit", "allowed_repos"] } })!;
  assert.equal(originOf(s, "limit"), "host.toml");
  assert.equal(originOf(s, "allowed_repos"), "host.toml");
  assert.equal(originOf(s, "busy_above_pct"), "default");
  assert.equal(originOf({ from_file: [] }, "limit"), "default");
});

test("why: a worker that takes work with all its slots has no line", () => {
  assert.equal(hostWhy(base({ load: { ...NO_LOAD, slots_max: 8 } })), null);
  assert.equal(hostWhy(base({ load: NO_LOAD, slotsLimit: 8 })), null, "no maximum reported: nothing to compare");
});

test("why: busy says the worker's own reason, or that none was given", () => {
  assert.equal(hostWhy(base({ load: { ...NO_LOAD, slots_max: 8, busy: true, busy_reason: "CPU 72 %" } })), "busy: CPU 72 %");
  assert.equal(hostWhy(base({ load: { ...NO_LOAD, slots_max: 8, busy: true } })), "busy: no reason reported");
});

test("why: paused and other reasons come from the worker's checks", () => {
  assert.equal(hostWhy(base({ accepting: false, guards: [{ name: "pause", ok: false, detail: "project paused" }] })), "paused: project paused");
  assert.equal(hostWhy(base({ accepting: false, guards: [pauseOk, { name: "memory_free", ok: false, detail: "13.1 GB available, need 14" }] })), "takes no new work: low memory (13.1 GB available, need 14)");
  assert.equal(hostWhy(base({ accepting: false, guards: [] })), "takes no new work: no reason reported");
});

test("why: fewer slots than the maximum is a count; 'memory' is never named", () => {
  const w = hostWhy(base({ slotsLimit: 5, load: { ...NO_LOAD, slots_max: 8, mem_pct: 95 } }));
  assert.equal(w, "5 of 8 slots in effect");
  assert.ok(!/memory/i.test(w ?? ""));
  assert.equal(hostWhy(base({ slotsLimit: 5, load: { ...NO_LOAD, slots_max: 8 }, settings: settingsOf({ settings: { limit: 8, slots_mode: "auto" } }) })), "5 of 8 slots in effect (automatic slots)");
  // the maximum may come from the settings when the record has no slots_max
  assert.equal(hostWhy(base({ slotsLimit: 3, load: NO_LOAD, settings: settingsOf({ settings: { limit: 8 } }) })), "3 of 8 slots in effect");
});

test("why: busy and fewer slots are both said; a full worker is said when nothing else is", () => {
  assert.equal(hostWhy(base({ slotsLimit: 4, load: { ...NO_LOAD, slots_max: 8, busy: true, busy_reason: "memory 91 %" } })), "busy: memory 91 %; 4 of 8 slots in effect");
  assert.equal(hostWhy(base({ slotsUsed: 8 })), "all 8 slots in use");
});

test("why: an offline worker is offline, whatever its last report said", () => {
  assert.equal(hostWhy(base({ stale: true, reportAgeS: 600, load: { ...NO_LOAD, busy: true, busy_reason: "CPU 99 %" } })), "offline: last report 10 min old");
  assert.equal(hostWhy(base({ stale: true, reportAgeS: null })), "offline: no report time");
});

test("why: a hostile detail is one line of plain text", () => {
  const w = hostWhy(base({ accepting: false, guards: [{ name: "memory_free", ok: false, detail: `x‮\n${"z".repeat(500)}` }] }));
  assert.ok(w && [...w].length <= 300 && !/[‮\n]/.test(w));
});

test("the slots mode is found under its host.toml key", async () => {
  const { originOf } = await import("./host-load.ts");
  assert.equal(originOf({ from_file: ["slots"] }, "slots_mode"), "host.toml");
  assert.equal(originOf({ from_file: [] }, "slots_mode"), "default");
});

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

test("panel: two Bridges with a worker of one name are told apart by the Bridge in the link", () => {
  const hosts = [{ name: "build-1", bridge_id: A, cpu_pct: 10 }, { name: "build-1", bridge_id: B, cpu_pct: 90 }, { name: "other", bridge_id: B, cpu_pct: 5 }];
  assert.equal(findHost(hosts, setId("build-1", B))?.cpu_pct, 90);
  assert.equal(findHost(hosts, setId("build-1", A))?.cpu_pct, 10);
  assert.equal(findHost(hosts, setId("other"))?.cpu_pct, 5, "a name used once needs no Bridge");
  assert.equal(findHost(hosts, setId("other", A)), undefined, "a Bridge that has no such worker finds none");
  assert.equal(findHost(hosts, setId("odd name@x/y"))?.name, undefined);
  assert.equal(findHost([{ name: "odd name@x/y", bridge_id: A }], setId("odd name@x/y"))?.bridge_id, A);
});

test("slots maximum: one answer for the row, the panel and the line under the name", () => {
  const withLimit = settingsOf({ settings: { limit: 8 } });
  assert.equal(slotsMaxOf({ slots_max: 16 }, withLimit), 16, "the reported maximum wins");
  assert.equal(slotsMaxOf({ slots_max: null }, withLimit), 8, "else the configured limit");
  assert.equal(slotsMaxOf({ slots_max: null }, null), null);
  // the line says "3 of 8" exactly when the maximum shown is 8
  const h = base({ slotsLimit: 3, load: NO_LOAD, settings: withLimit });
  assert.equal(hostWhy(h), `3 of ${slotsMaxOf(h.load, h.settings)} slots in effect`);
});

test("the slots phrase is fixed; a missing number is a dash", async () => {
  const { slotsLine, slotsHelp } = await import("./host-load.ts");
  assert.equal(slotsLine(3, 4, 16), "3 running · 4 allowed now of 16");
  assert.equal(slotsLine(0, 8, null), "0 running · 8 allowed now of —");
  assert.equal(slotsLine(undefined, null, undefined), "— running · — allowed now of —");
  assert.match(slotsHelp("auto"), /set automatically from free memory and load/);
  assert.doesNotMatch(slotsHelp("fixed"), /^Allowed now is set automatically/);
  assert.match(slotsHelp(null), /free memory and load/);
});

const seen = new Date("2026-12-19T14:00:00Z");
const at = (s: number) => new Date(seen.getTime() + s * 1000);

const STALE_S = 120; // push every 30 s

test("a worker is offline when it was silent for 90 s at its Bridge's last sync", () => {
  const h = { stale: false, reportAt: "2026-12-19T13:59:55Z", reportAgeS: 5, seenAt: seen };
  assert.equal(reportAgeNow(h, seen), 5);
  const sync = (s: number) => ({ ...h, syncedAt: at(s) });
  assert.equal(offlineNow(sync(OFFLINE_AFTER_S - 5), at(OFFLINE_AFTER_S - 5), STALE_S), false, "exactly 90 s old is still online");
  // the record did not change, so seenAt stands still; the later syncs show that the worker is gone
  assert.equal(offlineNow(sync(OFFLINE_AFTER_S - 4), at(OFFLINE_AFTER_S - 4), STALE_S), true);
});

test("a late copy does not make a healthy worker offline; a silent Bridge does", () => {
  const h = { stale: false, reportAt: "2026-12-19T13:59:30Z", reportAgeS: 30, seenAt: seen, syncedAt: at(20) };
  assert.equal(offlineNow(h, at(76), STALE_S), false, "106 s since the report, but it was 50 s old at the last sync");
  assert.equal(offlineNow(h, at(20 + STALE_S), STALE_S), false);
  assert.equal(offlineNow(h, at(21 + STALE_S), STALE_S), true, "the Bridge is offline too by now");
});

test("without report_at the age at the copy plus the time since the copy is used", () => {
  const h = { stale: false, reportAt: null, reportAgeS: 20, seenAt: seen, syncedAt: null };
  assert.equal(reportAgeNow(h, at(30)), 50);
  assert.equal(offlineNow({ ...h, syncedAt: at(70) }, at(70), STALE_S), false);
  assert.equal(offlineNow({ ...h, syncedAt: at(71) }, at(71), STALE_S), true);
  assert.equal(offlineNow(h, at(STALE_S), STALE_S), false, "no sync time: the time of the copy counts");
  assert.equal(offlineNow(h, at(STALE_S + 1), STALE_S), true);
  assert.equal(reportAgeNow({ ...h, reportAgeS: null }, at(30)), null, "no time at all: no age, and not offline by guess");
  assert.equal(offlineNow({ ...h, reportAgeS: null }, at(9999), STALE_S), false);
});

test("a copy that already says stale stays offline; a clock ahead of ours is not negative", () => {
  assert.equal(offlineNow({ stale: true, reportAt: "2026-12-19T14:00:00Z", reportAgeS: 0, seenAt: seen, syncedAt: seen }, seen, STALE_S), true);
  assert.equal(reportAgeNow({ reportAt: "2026-12-19T14:00:30Z", reportAgeS: 0, seenAt: seen }, seen), 0);
});

test("the offline line uses the age now, not the age when the copy was made", () => {
  assert.equal(hostWhy(base({ stale: true, reportAgeS: 5, ageNowS: 600 })), "offline: last report 10 min old");
});

test("facts: version, report time, disk size and runner versions as sent; nothing guessed", () => {
  assert.deepEqual(factsOf({ version: "0.19.2", report_at: "2026-12-19T13:59:55+00:00", disk_total_gb: 480, runners: [{ name: "claude", version: "2.1.4", type: "claude_agent" }, { name: 5 }, "x"] }), {
    version: "0.19.2", report_at: "2026-12-19T13:59:55.000Z", disk_total_gb: 480, runners: [{ name: "claude", version: "2.1.4", type: "claude_agent" }],
  });
  assert.deepEqual(factsOf({}), { ...NO_FACTS });
  assert.deepEqual(factsOf(null), NO_FACTS);
  assert.deepEqual(factsOf({ version: 3, report_at: "not a time", disk_total_gb: -1, runners: "no" }), NO_FACTS);
  assert.equal(factsOf({ version: "<b>1</b>\u202E" }).version, "<b>1</b>", "text only; direction marks go");
});

/* ---------- one word, Paused, with the reason (ticket 4868) ---------- */

const NOW = new Date("2026-12-22T12:00:00Z");
const pauses = (...p: Record<string, unknown>[]) => p.map((x) => ({ scope: "host:w1", since: "2026-12-22T10:00:00Z", ...x }));
const held = (p: unknown[], more: Partial<WhyInput> = {}) =>
  base({ accepting: false, now: NOW, guards: [{ name: "pause", ok: false, detail: "paused" }], pause: pauseFor("w1", p), ...more });

test("why: paused by a person says who, when, the note and when it ends", () => {
  assert.equal(hostWhy(held(pauses({ set_by: "Alex" }))), "by Alex, 2 h ago");
  assert.equal(hostWhy(held(pauses({ set_by: "Alex", note: "disk swap" }))), "by Alex, 2 h ago · disk swap");
  assert.equal(hostWhy(held(pauses({ set_by: "Alex", note: "disk swap", until: "2026-12-22T15:00:00Z" }))), "by Alex, 2 h ago · disk swap · ends in 3 h");
});

test("why: paused by torca says the reason and when it resumes", () => {
  assert.equal(hostWhy(held(pauses({ set_by: "budget", reason: "daily budget reached", auto_resume: true, until: "2026-12-23T00:00:00Z" }))), "by torca: daily budget reached, resumes in 12 h");
  assert.equal(hostWhy(held(pauses({ set_by: "", reason: "quota exhausted", auto_resume: true }))), "by torca: quota exhausted, resumes by itself");
});

test("why: a pause of everything counts for each host, its own pause first; an inactive one holds nothing", () => {
  const all = { scope: "all", set_by: "Sam", since: "2026-12-22T11:00:00Z" };
  assert.equal(hostWhy(held([all])), "by Sam, 1 h ago");
  assert.equal(hostWhy(held([all, ...pauses({ set_by: "Alex" })])), "by Alex, 2 h ago");
  assert.equal(pauseFor("w1", [{ ...all, active: false }]), null);
  assert.equal(pauseFor("w1", [{ scope: "host:w2", set_by: "Sam", since: "2026-12-22T11:00:00Z" }]), null);
});

test("why: a drain says what it waits for: 5 jobs, 1 job, none", () => {
  assert.equal(hostWhy(base({ draining: true, accepting: false, slotsUsed: 5 })), "finishing 5 jobs, then ready for maintenance");
  assert.equal(hostWhy(base({ draining: true, accepting: false, slotsUsed: 1 })), "finishing 1 job, then ready for maintenance");
  assert.equal(hostWhy(base({ draining: true, accepting: false, slotsUsed: 0 })), "empty, ready for maintenance");
});

test("why: paused and draining at once gives the reason of the drain; offline wins over both", () => {
  assert.equal(hostWhy(held(pauses({ set_by: "Alex" }), { draining: true, slotsUsed: 3 })), "finishing 3 jobs, then ready for maintenance");
  assert.equal(hostWhy(held(pauses({ set_by: "Alex" }), { draining: true, stale: true })), "offline: last report 5 s old");
});

test("the CLI version is taken out of the runner's version text; another text stays as reported", () => {
  assert.equal(cliVersion("claude-agent-sdk 0.2.195, Claude Code 2.1.348"), "2.1.348");
  assert.equal(cliVersion("0.71"), "0.71");
  assert.equal(cliVersion("claude-agent-sdk 0.2.195"), "claude-agent-sdk 0.2.195");
  assert.equal(cliVersion(null), null);
});
