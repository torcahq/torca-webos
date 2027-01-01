/**
 * The agent console as the Bridge sends it (one string per line of the run's log), turned into the steps the console
 * view draws. The line format is the worker's console file (torca `console.py`): every physical line starts with a tag.
 *
 *   [agent] text              what the agent wrote (`[agent 7>]` from a subagent)
 *   [tool N] Name {json}      call N and its input as JSON on one line; split at 2 KiB onto more lines with the same
 *                             tag and name, ended by a `[cut]` piece when the input was over 8 KiB
 *   [tool N] Name: text       the older form: the input as text, more of it on `[in N] text` lines
 *   [out N] text              the result of call N; [err N] when the tool reported an error. Results are matched by N,
 *                             so parallel calls and late results land on their own call
 *   [out N] [cut]             the middle of that result was not kept (the writer cannot tell this from an output line
 *                             that says "[cut]"; it is read as the cut)
 *   [cut] message             text was removed here: the run limit, or "… of output N not kept"
 *   anything else             torca's own phase lines
 *
 * A tag counts only at the very start of a physical line, so `[out 9] [agent] hi` stays output of call 9.
 *
 * Lines are untrusted text. This file only splits and groups them; the view shows every string as a text node, never as
 * HTML, with control and direction characters made visible (`visible()`). Nothing here throws on any input.
 *
 * Plain relative imports only: the tests run this file directly with Node.
 */

/** One line of the run's log: `n` its index, `at` when its chunk reached the web app (ms), null when unknown. */
export type ConsoleLine = { n: number; text: string; at?: number | null };

export type CallResult = {
  error: boolean;
  lines: string[];
  /** indexes into `lines` before which text was removed (a cut at the end has index lines.length) */
  cuts: number[];
  /** what the writer said about a cut, when it said anything */
  cutNote: string | null;
  at: number | null;
};

export type Call = {
  kind: "call";
  /** from the line the step starts at (2n + 1; a gap 2n): stable when earlier lines are loaded or the oldest dropped */
  id: number;
  /** first line of the step */
  n: number;
  call: number;
  name: string;
  /** the input as written: JSON (form "json") or text (form "text"); "" when none */
  input: string;
  form: "json" | "text" | "none";
  /** the input was over 8 KiB: only its start is kept, so JSON may not parse */
  inputCut: boolean;
  /** a result arrived but no `[tool N]` line is loaded for it (it is in a part not loaded) */
  orphan: boolean;
  /** after the run's 2 MiB limit only the tags were written: no input and no output text */
  bare: boolean;
  res: CallResult | null;
  at: number | null;
};

export type Step =
  | Call
  | { kind: "agent"; id: number; n: number; sub: string | null; lines: string[]; cut: boolean; at: number | null }
  | { kind: "phase"; id: number; n: number; text: string; at: number | null }
  /** the run's 2 MiB limit: later steps carry only their tags */
  | { kind: "limit"; id: number; n: number; text: string; at: number | null }
  /** a bare `[cut]` the view cannot place on a call */
  | { kind: "cut"; id: number; n: number; text: string; at: number | null }
  /** the copy does not hold lines [from, to) */
  | { kind: "gap"; id: number; n: number; from: number; to: number; at: null };

const TAG = /^\[(agent(?: (\d{1,9})>)?|tool (\d{1,9})|in (\d{1,9})|out (\d{1,9})|err (\d{1,9})|cut)\]( |$)/;

export type Tagged =
  | { t: "agent"; sub: string | null; rest: string }
  | { t: "tool" | "in" | "out" | "err"; call: number; rest: string }
  | { t: "cut"; rest: string }
  | { t: "phase"; rest: string };

export function tagOf(text: string): Tagged {
  const m = TAG.exec(text);
  if (!m) return { t: "phase", rest: text };
  const rest = text.slice(m[0].length);
  if (m[1].startsWith("agent")) return { t: "agent", sub: m[2] ?? null, rest };
  if (m[3] !== undefined) return { t: "tool", call: Number(m[3]), rest };
  if (m[4] !== undefined) return { t: "in", call: Number(m[4]), rest };
  if (m[5] !== undefined) return { t: "out", call: Number(m[5]), rest };
  if (m[6] !== undefined) return { t: "err", call: Number(m[6]), rest };
  return { t: "cut", rest };
}

export const CUT = "[cut]";
const OUTPUT_OF = /\boutput (\d{1,9})\b/;
const RUN_LIMIT = /^run limit/i;

/** "Bash {…}" → JSON form; "Bash: text" → text form; "Bash" → no input. The name is one word (the writer cuts it at 80). */
function splitTool(rest: string): { name: string; input: string; form: Call["form"] } {
  const i = rest.indexOf(" ");
  const head = i < 0 ? rest : rest.slice(0, i);
  const input = i < 0 ? "" : rest.slice(i + 1);
  if (head.endsWith(":") && head.length > 1) return { name: head.slice(0, -1), input, form: "text" };
  return { name: head, input, form: input ? "json" : "none" };
}

/**
 * Lines (ascending `n`) → steps. Lines of one call sit wherever they arrived: results are matched to their call by
 * number, so a late result of a parallel call joins its own row and never moves the rows after it. A jump in `n` makes a
 * `gap` step, and nothing is joined across it except results to a call already seen.
 */
export function buildSteps(lines: ConsoleLine[]): Step[] {
  const out: Step[] = [];
  const calls = new Map<number, Call>();
  let prev = -1;
  let agent: Extract<Step, { kind: "agent" }> | null = null;
  let afterLimit = false;
  // A step's id comes from the line it starts at, not from its place in the list: loading earlier lines (or dropping the
  // oldest) must not move an opened row, the focus or a pause mark onto another step. One line starts at most one step,
  // and the gap before it gets the even id.
  const push = <S extends Step>(s: S): S => {
    s.id = s.kind === "gap" ? 2 * s.n : 2 * s.n + 1;
    out.push(s);
    return s;
  };
  const callOf = (num: number, n: number, at: number | null): Call => {
    let c = calls.get(num);
    if (!c) {
      c = push<Call>({ kind: "call", id: 0, n, call: num, name: "", input: "", form: "none", inputCut: false, orphan: true, bare: false, res: null, at });
      calls.set(num, c);
    }
    return c;
  };

  for (const { n, text, at: rawAt } of lines) {
    const at = rawAt ?? null;
    if (prev >= 0 && n !== prev + 1) {
      push({ kind: "gap", id: 0, n, from: prev + 1, to: n, at: null });
      agent = null;
    }
    prev = n;
    const t = tagOf(text);
    if (t.t !== "agent") agent = null;
    switch (t.t) {
      case "agent": {
        if (agent && agent.sub === t.sub) {
          if (t.rest === CUT) agent.cut = true;
          else agent.lines.push(t.rest);
        } else agent = push({ kind: "agent", id: 0, n, sub: t.sub, lines: t.rest === CUT ? [] : [t.rest], cut: t.rest === CUT, at });
        break;
      }
      case "tool": {
        const s = splitTool(t.rest);
        const c = calls.get(t.call);
        if (c && !c.orphan && c.name === s.name) {
          // a long input continues on lines that repeat "[tool N] Name "
          if (s.input === CUT) c.inputCut = true;
          else c.input += s.input;
        } else if (c && c.orphan) {
          // the call line after a result of it (both reached us; order is the writer's)
          Object.assign(c, { name: s.name, input: s.input, form: s.form, orphan: false });
        } else if (!c) {
          const nc = callOf(t.call, n, at);
          Object.assign(nc, { name: s.name, input: s.input === CUT ? "" : s.input, form: s.form, orphan: false, inputCut: s.input === CUT, bare: afterLimit && !s.input });
        }
        // a second, different `[tool N]` (not written by the worker) is ignored: N names one call
        break;
      }
      case "in": {
        const c = callOf(t.call, n, at);
        if (c.form === "none") c.form = "text";
        c.input += (c.input ? "\n" : "") + t.rest;
        break;
      }
      case "out":
      case "err": {
        const c = callOf(t.call, n, at);
        if (!c.res) c.res = { error: false, lines: [], cuts: [], cutNote: null, at };
        if (t.t === "err") c.res.error = true;
        if (t.rest === CUT) c.res.cuts.push(c.res.lines.length);
        else c.res.lines.push(t.rest);
        break;
      }
      case "cut": {
        const m = OUTPUT_OF.exec(t.rest);
        if (RUN_LIMIT.test(t.rest)) {
          afterLimit = true;
          push({ kind: "limit", id: 0, n, text: t.rest, at });
        } else if (m && calls.has(Number(m[1]))) {
          const c = calls.get(Number(m[1]))!;
          if (!c.res) c.res = { error: false, lines: [], cuts: [], cutNote: null, at };
          c.res.cuts.push(c.res.lines.length);
          c.res.cutNote = t.rest;
        } else push({ kind: "cut", id: 0, n, text: t.rest, at });
        break;
      }
      case "phase":
        push({ kind: "phase", id: 0, n, text: t.rest, at });
        break;
    }
  }
  return out;
}

/* ---------- reading a step ---------- */

/** Tools whose calls change files (the Changes filter). Shell commands can change files too; the view says so. */
export const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
export const isEdit = (s: Step): s is Call => s.kind === "call" && EDIT_TOOLS.has(s.name);
export const isError = (s: Step): s is Call => s.kind === "call" && Boolean(s.res?.error);

/** What is left of colour codes: the writer turns ESC into "?", so `?[32m` arrives (and a real ESC, should one). */
const ANSI = /(?:\?|\u001b)\[[0-9;]{0,12}[A-Za-z]/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

export type Input = { json: Record<string, unknown> | null; file: string | null; summary: string; command: string | null };

/** A JSON string value of `key`, read with a pattern when the JSON was cut and does not parse. */
function pick(json: Record<string, unknown> | null, raw: string, key: string): string | null {
  if (json) return typeof json[key] === "string" ? (json[key] as string) : null;
  const m = new RegExp(`"${key}": ?"((?:[^"\\\\]|\\\\.)*)`).exec(raw);
  if (!m) return null;
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return m[1];
  }
}

/** A long path keeps its end, where the file's name is. */
export function shortPath(p: string, max = 60): string {
  if (p.length <= max) return p;
  const parts = p.split("/");
  let s = parts.pop() ?? p;
  while (parts.length && s.length + parts[parts.length - 1].length + 1 <= max - 2) s = `${parts.pop()}/${s}`;
  return `…/${s}`;
}

/** What a call was asked: the command, the file, the pattern… read from the JSON input, or the text input. */
export function inputOf(c: Call): Input {
  if (c.form === "text") {
    const first = c.input.split("\n").find((l) => l.trim()) ?? "";
    return { json: null, file: null, summary: first.replace(/\s+/g, " ").trim(), command: c.input };
  }
  let json: Record<string, unknown> | null = null;
  try {
    const v: unknown = JSON.parse(c.input);
    if (v && typeof v === "object" && !Array.isArray(v)) json = v as Record<string, unknown>;
  } catch {
    // cut at 8 KiB, or not JSON: read the fields with a pattern
  }
  const file = pick(json, c.input, "file_path") ?? pick(json, c.input, "notebook_path");
  const command = pick(json, c.input, "command");
  const summary = command ?? (file && shortPath(file)) ?? pick(json, c.input, "pattern") ?? pick(json, c.input, "url") ?? pick(json, c.input, "query") ?? pick(json, c.input, "description") ?? pick(json, c.input, "prompt") ?? c.input;
  return { json, file, summary: summary.replace(/\s+/g, " ").trim(), command };
}

/** The last line of a result that says something: where test runners and stack traces put their summary. */
export function lastLine(lines: string[]): string {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = stripAnsi(lines[i]).trim();
    if (l) return l;
  }
  return "";
}

/** Every string of a step, for search (folded output and inputs included). */
export function textOf(s: Step): string {
  switch (s.kind) {
    case "call":
      return [s.name, s.input, ...(s.res?.lines ?? [])].join("\n");
    case "agent":
      return s.lines.join("\n");
    case "gap":
      return "";
    default:
      return s.text;
  }
}

export type Filter = "all" | "agent" | "errors" | "changes";

/** Phase lines, the limit and gaps are never hidden by a filter: an error must not be read without where it happened. */
export function shows(s: Step, f: Filter): boolean {
  if (f === "all" || s.kind === "phase" || s.kind === "limit" || s.kind === "gap") return true;
  if (f === "agent") return s.kind === "agent";
  if (f === "errors") return isError(s);
  return isEdit(s);
}

export type Counts = Record<Filter, number> & { files: number };

export function countSteps(steps: Step[]): Counts {
  let all = 0;
  let agent = 0;
  let errors = 0;
  let changes = 0;
  const files = new Set<string>();
  for (const s of steps) {
    if (s.kind === "agent") agent++;
    if (s.kind !== "call") continue;
    all++;
    if (s.res?.error) errors++;
    if (EDIT_TOOLS.has(s.name)) {
      changes++;
      const f = inputOf(s).file;
      if (f) files.add(f);
    }
  }
  return { all, agent, errors, changes, files: files.size };
}

/** Steps whose text holds `q` (case-insensitive, colour codes removed). Empty `q`: none. */
export function searchSteps(steps: Step[], q: string, f: Filter): Step[] {
  const want = q.trim().toLowerCase();
  if (!want) return [];
  return steps.filter((s) => shows(s, f) && stripAnsi(textOf(s)).toLowerCase().includes(want));
}

/** Calls without a result yet, oldest first (several at once when the agent calls tools in parallel). */
export const openCalls = (steps: Step[]) => steps.filter((s): s is Call => s.kind === "call" && !s.res && !s.bare && !s.orphan);

/* ---------- untrusted text ---------- */

// built at run time: the project's compile target is older than property escapes
// a newline is kept: the view joins an agent message's lines with it (a log line itself never holds one)
const UNSAFE = new RegExp("(?!\\n)[\\p{Cc}\\p{Cf}\\u2028\\u2029]", "u");
const UNSAFE_G = new RegExp("((?!\\n)[\\p{Cc}\\p{Cf}\\u2028\\u2029])", "gu");

/** A piece of a line as it is drawn: plain text, or a control or direction character shown as its code, never obeyed. */
export type Piece = { text: string } | { ctl: string };

/**
 * `s` split into text and visible marks for control and format characters (bidi overrides and isolates, zero-width
 * characters, line separators, C0 and C1 controls; not the newline). A tab becomes spaces. Longer than `max` characters: cut, and said.
 */
export function visible(s: string, max = 4000): Piece[] {
  let text = s;
  let more = 0;
  if (text.length > max) {
    more = text.length - max;
    text = text.slice(0, max);
  }
  const out: Piece[] = [];
  if (!UNSAFE.test(text)) out.push({ text });
  else
    for (const part of text.split(UNSAFE_G)) {
      if (!part) continue;
      if (part === "\t") out.push({ text: "    " });
      else if (part.length <= 2 && UNSAFE.test(part)) out.push({ ctl: `U+${part.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}` });
      else out.push({ text: part });
    }
  if (more) out.push({ text: `… (${more.toLocaleString("en-GB")} more characters not drawn)` });
  return out;
}

/** The text of the whole log, as the worker wrote it: the download. */
export const toText = (lines: ConsoleLine[]) => lines.map((l) => l.text).join("\n") + (lines.length ? "\n" : "");

/** Byte size of lines as stored (UTF-8, one newline each). */
export function byteSize(lines: ConsoleLine[]): number {
  let b = 0;
  const enc = new TextEncoder();
  for (const l of lines) b += enc.encode(l.text).length + 1;
  return b;
}

/** Steps after the one with id `id` (the "n new" of a paused console): by id, so steps loaded above it never count. */
export const countAfter = (steps: Step[], id: number) => steps.reduce((n, s) => (s.id > id ? n + 1 : n), 0);
