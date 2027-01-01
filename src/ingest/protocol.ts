/**
 * `torca.cloud/1` as the service speaks it: names, limits, answers and the check of every message against the
 * protocol's own JSON Schema (`cloud-1.json`, copied unchanged from the torca repo's docs/schemas/).
 *
 * The check interprets the subset of JSON Schema that file uses (type, properties, required, items, anyOf, $ref,
 * const, minimum, maximum, minLength, minItems, pattern, format date-time, additionalProperties as a schema). Unknown members
 * are allowed at every level, as the protocol says. No dependency: a full validator would be bigger than the file.
 *
 * No Next.js imports here (src/ingest/ may move to its own service).
 */
import cloud from "./cloud-1.json" with { type: "json" };

export const PROTOCOL = "torca.cloud/1";
export const PROTOCOLS = [PROTOCOL];

/** Service limits, sent in hello_answer.limits and enforced on every call. */
export const LIMITS = {
  max_body_bytes: 1_048_576,
  max_records: 500,
  max_events: 500,
  max_log_chunk_bytes: 65_536,
  max_gap_events: 50_000,
} as const;
/**
 * The default push interval, in seconds: PUSH_INTERVAL_S (10–3600, default 30). An admin overrides it
 * on Settings → General (src/server/settings.ts); the app names it in every answer and the connector
 * follows it. Longer means fewer writes and older data on the screens.
 */
export const INTERVAL_S = (() => {
  const n = Number(process.env.PUSH_INTERVAL_S ?? 30);
  return Number.isFinite(n) ? Math.min(3600, Math.max(10, Math.round(n))) : 30;
})();
/** A watched Bridge syncs every 3 s (20 a minute) and sends up to 4 log chunks per watched run and pass. */
export const CALLS_PER_MINUTE = 240;

export type Call = "hello" | "sync" | "logs" | "bye";

/* ---------- refusals ---------- */

export type RefusalCode = "bad_request" | "unauthorized" | "foreign" | "other_instance" | "other_installation" | "too_large" | "upgrade_required" | "rate_limited" | "unavailable";
const STATUS: Record<RefusalCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  /** the subject belongs to another Bridge (a log chunk of a run that is not this Bridge's) */
  foreign: 403,
  other_instance: 409,
  other_installation: 409,
  too_large: 413,
  upgrade_required: 426,
  rate_limited: 429,
  unavailable: 503,
};

/** A call the service does not carry out. Thrown anywhere in src/ingest/, answered by handle(). */
export class Refusal extends Error {
  readonly status: number;
  readonly code: RefusalCode;
  readonly reason: string;
  readonly extra: { retry_after_s?: number; protocols?: string[] };
  // plain fields, not parameter properties: Node runs this file by stripping types only
  constructor(code: RefusalCode, reason: string, extra: { retry_after_s?: number; protocols?: string[] } = {}) {
    super(`${code}: ${reason}`);
    this.code = code;
    this.reason = reason;
    this.extra = extra;
    this.status = STATUS[code];
  }
  body() {
    return {
      schema: PROTOCOL,
      message: "refusal",
      refusal: { code: this.code, reason: this.reason, retry_after_s: this.extra.retry_after_s ?? null, protocols: this.extra.protocols ?? null },
    };
  }
}

/* ---------- schema check ---------- */

type Schema = {
  type?: string;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  $ref?: string;
  const?: unknown;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  minItems?: number;
  pattern?: string;
  format?: string;
  additionalProperties?: boolean | Schema;
};

const defs = (cloud as unknown as { $defs: Record<string, Schema> }).$defs;
/** record kind → its data model, e.g. host → HostData */
export const KINDS: Record<string, Schema> = Object.fromEntries(
  Object.entries((cloud as unknown as { "x-torca-kinds": Record<string, string> })["x-torca-kinds"])
    // torca's merger left the tool; an old Bridge may still send its records, and no screen shows them
    .filter(([k]) => !k.startsWith("merge_"))
    .map(([k, ref]) => [k, resolve(ref)]),
);

function resolve(ref: string): Schema {
  const name = ref.replace(/^#\/\$defs\//, "");
  const s = defs[name];
  if (!s) throw new Error(`cloud-1.json has no ${ref}`);
  return s;
}

const patterns = new Map<string, RegExp>();
// RFC 3339 date-time (the protocol writes UTC with Z; an offset is still a valid time)
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

const typeOk = (t: string, v: unknown) => {
  switch (t) {
    case "object":
      return typeof v === "object" && v !== null && !Array.isArray(v);
    case "array":
      return Array.isArray(v);
    case "string":
      return typeof v === "string";
    case "integer":
      return typeof v === "number" && Number.isSafeInteger(v);
    case "number":
      return typeof v === "number" && Number.isFinite(v);
    case "boolean":
      return typeof v === "boolean";
    case "null":
      return v === null;
    default:
      return true;
  }
};

/** The first problem of `v` against `s`, as "path: what", or null when it fits. */
export function check(s: Schema, v: unknown, path = "$"): string | null {
  if (s.$ref) return check(resolve(s.$ref), v, path);
  if (s.anyOf) {
    let first: string | null = null;
    for (const alt of s.anyOf) {
      const p = check(alt, v, path);
      if (!p) return null;
      first ??= p;
    }
    return first;
  }
  if (s.type && !typeOk(s.type, v)) return `${path}: must be ${s.type}`;
  if (s.const !== undefined && v !== s.const) return `${path}: must be ${JSON.stringify(s.const)}`;
  if (typeof v === "number" && s.minimum !== undefined && v < s.minimum) return `${path}: must be at least ${s.minimum}`;
  if (typeof v === "number" && s.maximum !== undefined && v > s.maximum) return `${path}: must be at most ${s.maximum}`;
  if (typeof v === "string") {
    if (v.includes("\u0000")) return `${path}: contains a NUL character`;
    if (s.minLength !== undefined && [...v].length < s.minLength) return `${path}: too short`;
    if (s.pattern) {
      let re = patterns.get(s.pattern);
      if (!re) patterns.set(s.pattern, (re = new RegExp(s.pattern, "u")));
      if (!re.test(v)) return `${path}: does not match ${s.pattern}`;
    }
    if (s.format === "date-time" && (!DATE_TIME.test(v) || Number.isNaN(Date.parse(v)))) return `${path}: must be an RFC 3339 time`;
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems) return `${path}: needs at least ${s.minItems} items`;
    if (s.items) {
      for (let i = 0; i < v.length; i++) {
        const p = check(s.items, v[i], `${path}[${i}]`);
        if (p) return p;
      }
    }
  }
  if (typeOk("object", v)) {
    const o = v as Record<string, unknown>;
    for (const r of s.required ?? []) if (!(r in o)) return `${path}.${r}: is required`;
    for (const [k, val] of Object.entries(o)) {
      const sub = s.properties?.[k] ?? (typeof s.additionalProperties === "object" ? s.additionalProperties : undefined);
      if (sub) {
        const p = check(sub, val, `${path}.${k}`);
        if (p) return p;
      } else if (typeof val === "string" && val.includes("\u0000")) {
        // members the schema does not know are kept, but Postgres cannot store NUL in text or jsonb
        return `${path}.${k}: contains a NUL character`;
      } else if (val !== null && typeof val === "object") {
        const p = check({}, val, `${path}.${k}`);
        if (p) return p;
      }
    }
  }
  if (Array.isArray(v) && !s.items) {
    for (let i = 0; i < v.length; i++) {
      const p = check({}, v[i], `${path}[${i}]`);
      if (p) return p;
    }
  }
  return null;
}

const MODEL: Record<Call, string> = { hello: "Hello", sync: "Sync", logs: "Logs", bye: "Bye" };

/** Checks a whole message of `call`; throws Refusal("bad_request") with the first problem. */
export function checkMessage(call: Call, body: unknown): void {
  const p = check(resolve(MODEL[call]), body);
  if (p) throw new Refusal("bad_request", `${call}: ${p}`);
}

/** Checks one record's `data` against its kind. Unknown kinds pass (they are ignored, not stored). */
export function checkRecordData(kind: string, data: unknown, path: string): void {
  const s = KINDS[kind];
  if (!s) return;
  const p = check(s, data ?? {}, path);
  if (p) throw new Refusal("bad_request", p);
}
