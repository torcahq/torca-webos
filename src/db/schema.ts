/**
 * Workspaces, Bridges and connection tokens (owned by the app), plus the copy of what each Bridge reports (written
 * only by ingest code, src/ingest/). Every copied table carries `org_id` (the
 * workspace) and `bridge_id`, and `bridge_id` is part of its key, so the same ids from two Bridges never clash.
 *
 * Plain relative imports only: scripts run this file directly with Node.
 */
import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, doublePrecision, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });

export type RunnerJson = { name: string; available: boolean; authenticated: boolean | null; auth_failed_at: string | null };
/** One check a host makes before it takes work, as its last report says. */
export type GuardJson = { name: string; ok: boolean; detail: string | null };
export type BudgetJson = {
  scope: string; window: string; jobs: number; max_jobs: number | null; usd: number; max_usd: number | null;
  window_start: string; window_end: string; reached: boolean; resumes_at: string | null;
};
export type PauseJson = { scope?: string; reason?: string; since?: string; until?: string | null; [k: string]: unknown };

/* ---------- owned by the app ---------- */

/** The one workspace of an installation. Every row names it, so the reads stay scoped the same way everywhere. */
export const DEFAULT_WORKSPACE_ID = "default";

export const workspaces = pgTable("workspaces", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** workspace settings an admin sets on Settings → Workspace (src/server/settings.ts); a missing key = its default */
  settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/** One machine that reports into a workspace. Holds at most one active connection token at a time. */
export const bridges = pgTable(
  "bridges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull().references(() => workspaces.id),
    name: text("name").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** set by ingest (hello / bye) */
    lastSeenAt: ts("last_seen_at"),
    connected: boolean("connected").notNull().default(false),
  },
  (t) => [unique("bridges_org_name").on(t.orgId, t.name), unique("bridges_org_id").on(t.orgId, t.id)],
);

/**
 * `torca_c_…` tokens. Only HMAC-SHA256(TOKEN_HMAC_KEY, token) is stored; `prefix` (first 12 characters) is for
 * display. Created and revoked by the app; ingest may only read them and set the `*_used_at` and installation
 * columns (column grants in db/roles.sql). Rules in src/server/tokens.ts.
 */
export const connectionTokens = pgTable(
  "connection_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    bridgeId: uuid("bridge_id").notNull(),
    hmac: text("hmac").notNull(),
    prefix: text("prefix").notNull(),
    scopes: text("scopes").array().notNull().default(sql`'{share}'::text[]`),
    createdBy: text("created_by"),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** hard end, e.g. 24 h after a newer token was made for the same Bridge */
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
    firstUsedAt: ts("first_used_at"),
    lastUsedAt: ts("last_used_at"),
    /** the Bridge installation the token was first used from; a second one is refused (409) */
    installationId: text("installation_id"),
  },
  (t) => [
    uniqueIndex("connection_tokens_hmac").on(t.hmac),
    index("connection_tokens_bridge").on(t.bridgeId),
    foreignKey({ name: "connection_tokens_bridge_fk", columns: [t.orgId, t.bridgeId], foreignColumns: [bridges.orgId, bridges.id] }).onDelete("cascade"),
  ],
);

/* ---------- copied from a Bridge (role torca_ingest writes, torca_app reads) ---------- */

/** `org_id` + `bridge_id` on every copied table; the pair must name a real Bridge of that workspace. */
const ownerColumns = () => ({ orgId: text("org_id").notNull(), bridgeId: uuid("bridge_id").notNull() });
const ownedBy = (name: string, t: { orgId: AnyPgColumn; bridgeId: AnyPgColumn }) =>
  foreignKey({ name: `${name}_bridge_fk`, columns: [t.orgId, t.bridgeId], foreignColumns: [bridges.orgId, bridges.id] }).onDelete("cascade");

/** One row per Bridge: the state of its last pass. */
export const syncState = pgTable("sync_state", {
  ...ownerColumns(),
  bridge: text("bridge").notNull(),
  syncedAt: ts("synced_at").notNull(),
  tookMs: integer("took_ms").notNull(),
  lastError: text("last_error"),
  errorAt: ts("error_at"),
  pauses: jsonb("pauses").$type<PauseJson[]>().notNull().default([]),
  truncated: boolean("truncated").notNull().default(false),
  /** `torca status --budgets --json`, refreshed once a minute */
  budgets: jsonb("budgets").$type<BudgetJson[]>().notNull().default([]),
  budgetsAt: ts("budgets_at"),
}, (t) => [primaryKey({ name: "sync_state_pkey", columns: [t.bridgeId] }), ownedBy("sync_state", t)]);

export const hosts = pgTable("hosts", {
  ...ownerColumns(),
  name: text("name").notNull(),
  accepting: boolean("accepting").notNull(),
  draining: boolean("draining").notNull(),
  slotsUsed: integer("slots_used").notNull(),
  slotsLimit: integer("slots_limit").notNull(),
  scratchFreeGb: doublePrecision("scratch_free_gb"),
  reportAgeS: integer("report_age_s"),
  stale: boolean("stale").notNull(),
  runners: jsonb("runners").$type<RunnerJson[]>().notNull().default([]),
  guards: jsonb("guards").$type<GuardJson[]>().notNull().default([]),
  seenAt: ts("seen_at").notNull(),
}, (t) => [primaryKey({ name: "hosts_pkey", columns: [t.bridgeId, t.name] }), ownedBy("hosts", t)]);

export const routes = pgTable("routes", {
  ...ownerColumns(),
  route: text("route").notNull(),
  unstarted: integer("unstarted").notNull(),
  seenAt: ts("seen_at").notNull(),
}, (t) => [primaryKey({ name: "routes_pkey", columns: [t.bridgeId, t.route] }), ownedBy("routes", t)]);

export const tickets = pgTable(
  "tickets",
  {
    ...ownerColumns(),
    id: integer("id").notNull(),
    state: text("state").notNull(),
    title: text("title").notNull(),
    project: text("project").notNull(),
    priority: integer("priority"),
    tier: text("tier"),
    size: text("size"),
    runs: integer("runs").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    externalRef: text("external_ref"),
    afterIds: integer("after_ids").array().notNull().default([]),
    branch: text("branch"),
    prUrl: text("pr_url"),
    costUsd: doublePrecision("cost_usd"),
    flags: jsonb("flags").$type<string[]>().notNull().default([]),
    /** where the ticket came from in a tracker, and the sets it belongs to; all free text from the Bridge, all optional */
    sourceSystem: text("source_system"),
    sourceType: text("source_type"),
    sourceId: text("source_id"),
    sourceKey: text("source_key"),
    sourceParent: text("source_parent"),
    /** only an http: or https: link without credentials is stored (src/ingest/store.ts) */
    sourceUrl: text("source_url"),
    sourceRev: text("source_rev"),
    /** `group` is a reserved word in SQL: the column is `grp` */
    group: text("grp"),
    release: text("release"),
    /** the id of the ticket's queue (`tqueue`), its priority band and who set the priority by hand; null from a Bridge before queues */
    queue: text("queue"),
    band: text("band"),
    prioritySetBy: text("priority_set_by"),
    prioritySetAt: ts("priority_set_at"),
    createdAt: ts("created_at").notNull(),
    updatedAt: ts("updated_at").notNull(),
    seenAt: ts("seen_at").notNull(),
  },
  (t) => [
    primaryKey({ name: "tickets_pkey", columns: [t.bridgeId, t.id] }),
    index("tickets_bridge_grp").on(t.bridgeId, t.group),
    index("tickets_bridge_release").on(t.bridgeId, t.release),
    ownedBy("tickets", t),
    index("tickets_org").on(t.orgId),
    index("tickets_state").on(t.state),
    index("tickets_updated").on(t.updatedAt),
    // keyset paging (src/db/lists.ts): newest change first, (bridge, id) breaks ties; per state and per project too
    index("tickets_org_updated_key").on(t.orgId, t.updatedAt, t.bridgeId, t.id),
    index("tickets_org_state_updated_key").on(t.orgId, t.state, t.updatedAt, t.bridgeId, t.id),
    index("tickets_org_project_updated_key").on(t.orgId, t.project, t.updatedAt, t.bridgeId, t.id),
    // groups and releases of a workspace (src/db/sets.ts), and their pickers
    index("tickets_org_grp").on(t.orgId, t.group),
    index("tickets_org_release").on(t.orgId, t.release),
    // a queue's held tickets and counts (src/db/queues.ts)
    index("tickets_org_queue_state").on(t.orgId, t.queue, t.state, t.updatedAt),
    // search: words in the title, source key, external ref (ILIKE '%…%'; extension pg_trgm, migration 0008)
    index("tickets_title_trgm").using("gin", t.title.op("gin_trgm_ops")),
    index("tickets_source_key_trgm").using("gin", t.sourceKey.op("gin_trgm_ops")),
    index("tickets_external_ref_trgm").using("gin", t.externalRef.op("gin_trgm_ops")),
  ],
);

export const runs = pgTable(
  "runs",
  {
    ...ownerColumns(),
    jobKey: text("job_key").notNull(),
    runId: text("run_id").notNull(),
    ticketId: integer("ticket_id"),
    project: text("project"),
    runner: text("runner"),
    route: text("route"),
    host: text("host"),
    state: text("state").notNull(),
    /** JobPhase from status --json while the run is active */
    phase: text("phase"),
    started: ts("started"),
    durationS: integer("duration_s"),
    runUrl: text("run_url"),
    seenAt: ts("seen_at").notNull(),
  },
  (t) => [
    primaryKey({ name: "runs_pkey", columns: [t.bridgeId, t.jobKey] }),
    ownedBy("runs", t),
    index("runs_org").on(t.orgId),
    index("runs_ticket").on(t.ticketId),
    index("runs_started").on(t.started),
    // keyset paging: newest first by start (or first seen), (bridge, job key) breaks ties; per project and per ticket too
    index("runs_org_sort_key").on(t.orgId, sql`coalesce(${t.started}, ${t.seenAt})`, t.bridgeId, t.jobKey),
    index("runs_org_project_sort_key").on(t.orgId, t.project, sql`coalesce(${t.started}, ${t.seenAt})`, t.bridgeId, t.jobKey),
    index("runs_org_ticket_sort_key").on(t.orgId, t.ticketId, sql`coalesce(${t.started}, ${t.seenAt})`, t.bridgeId, t.jobKey),
  ],
);

export const logLines = pgTable(
  "log_lines",
  {
    ...ownerColumns(),
    jobKey: text("job_key").notNull(),
    /** position in the run's log */
    n: integer("n").notNull(),
    ts: ts("ts").notNull(),
    level: text("level").notNull(),
    message: text("message").notNull(),
  },
  (t) => [primaryKey({ name: "log_lines_job_key_n_pk", columns: [t.bridgeId, t.jobKey, t.n] }), ownedBy("log_lines", t)],
);

export const runLogs = pgTable("run_logs", {
  ...ownerColumns(),
  jobKey: text("job_key").notNull(),
  hostLogPath: text("host_log_path"),
  fetchedAt: ts("fetched_at").notNull(),
  /** the run had ended when fetched; not fetched again */
  final: boolean("final").notNull().default(false),
}, (t) => [primaryKey({ name: "run_logs_pkey", columns: [t.bridgeId, t.jobKey] }), ownedBy("run_logs", t)]);

/**
 * Live run logs (`/connect/v1/logs`, story R3-INGLOGS): one row per chunk the connector sent, as sent. `offset` is the
 * index of the chunk's first line in the run's log; a repeat (same Bridge, run and offset) is ignored. Readers use only
 * lines that are contiguous (src/ingest/logs.ts), so chunks may arrive in any order. `end`: the run is finished and
 * every line was sent; `tail`: the last lines of a failed run, sent once without a watch.
 */
export const logChunks = pgTable(
  "log_chunks",
  {
    ...ownerColumns(),
    /** the run's job key (`log:<job key>` topic, `run_id` of the logs message) */
    jobKey: text("job_key").notNull(),
    offset: integer("offset").notNull(),
    lines: jsonb("lines").$type<string[]>().notNull().default([]),
    /**
     * How many lines the chunk holds, written at insert. Readers take it instead of `jsonb_array_length(lines)`, which
     * reads (detoasts) the whole text of every chunk. Null only on rows from before migration 0009 that the backfill
     * (scripts/backfill-n-lines.ts) has not reached yet; readers use `chunkLines()` for those.
     */
    nLines: integer("n_lines"),
    end: boolean("end").notNull().default(false),
    tail: boolean("tail").notNull().default(false),
    receivedAt: ts("received_at").notNull(),
  },
  (t) => [primaryKey({ name: "log_chunks_pkey", columns: [t.bridgeId, t.jobKey, t.offset] }), ownedBy("log_chunks", t)],
);

/** The number of lines of a stored chunk: the column, and (until the backfill has reached an old row) the array's length. */
export const chunkLines = () => sql<number>`coalesce(${logChunks.nLines}, jsonb_array_length(${logChunks.lines}))`.mapWith(Number);

/** `torca events export`: Bridge events and ticket events, copied incrementally (key: source table + id). */
export const events = pgTable(
  "events",
  {
    ...ownerColumns(),
    source: text("source").notNull(), // "events" or "ticket_events"
    id: integer("id").notNull(),
    ts: ts("ts").notNull(),
    kind: text("kind").notNull(),
    ticketId: integer("ticket_id"),
    jobKey: text("job_key"),
    createdBy: text("created_by"),
    body: text("body"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [primaryKey({ name: "events_source_id_pk", columns: [t.bridgeId, t.source, t.id] }), ownedBy("events", t), index("events_org").on(t.orgId), index("events_ts").on(t.ts), index("events_ticket").on(t.ticketId), index("events_kind").on(t.kind),
    // keyset paging: newest first, (bridge, source, id) breaks ties; the whole feed and one ticket's history
    index("events_org_ts_key").on(t.orgId, t.ts, t.bridgeId, t.source, t.id),
    index("events_org_ticket_ts_key").on(t.orgId, t.ticketId, t.ts, t.bridgeId, t.source, t.id),],
);

/** One point a minute for the trend charts. */
export const samples = pgTable("samples", {
  ...ownerColumns(),
  ts: ts("ts").notNull(),
  slotsUsed: integer("slots_used").notNull(),
  slotsTotal: integer("slots_total").notNull(),
  hostsReporting: integer("hosts_reporting").notNull(),
  ready: integer("ready").notNull(),
  activeRuns: integer("active_runs").notNull(),
  inReview: integer("in_review").notNull(),
}, (t) => [primaryKey({ name: "samples_pkey", columns: [t.bridgeId, t.ts] }), ownedBy("samples", t)]);

/**
 * Ticket queues (`tqueue`, docs/ticket-queues.md of torca), as `torca queue list` shows them. A deleted queue stays
 * with `deleted_at` while it can be restored (7 days), then the Bridge removes it. `old_names`: old name → until when
 * it still finds the queue.
 */
export const tqueues = pgTable("tqueues", {
  ...ownerColumns(),
  id: text("id").notNull(),
  name: text("name").notNull(),
  priority: text("priority").notNull(),
  weight: integer("weight").notNull(),
  sharePct: doublePrecision("share_pct").notNull(),
  /** null: no limit */
  maxRunning: integer("max_running"),
  route: text("route"),
  isDefault: boolean("is_default").notNull(),
  paused: boolean("paused").notNull(),
  projects: text("projects").array().notNull().default([]),
  running: integer("running").notNull(),
  ready: integer("ready").notNull(),
  held: integer("held").notNull(),
  changedAt: ts("changed_at"),
  changedBy: text("changed_by"),
  deletedAt: ts("deleted_at"),
  /** a closed queue keeps everything, has no share and opens again when a ticket comes to it (torca after 1.5.11) */
  closedAt: ts("closed_at"),
  oldNames: jsonb("old_names").$type<Record<string, string>>().notNull().default({}),
  /** what the queue is about (torca 1.10): sorted labels; a Bridge that sends none stores none */
  tags: text("tags").array().notNull().default([]),
  /** counts of torca 1.10; null: the Bridge did not send them (shown as a dash, never 0) */
  inReview: integer("in_review"),
  blocked: integer("blocked"),
  stuck: integer("stuck"),
  /** `blocked` or `stuck` is above 0 */
  needsAttention: boolean("needs_attention").notNull().default(false),
  seenAt: ts("seen_at").notNull(),
}, (t) => [primaryKey({ name: "tqueues_pkey", columns: [t.bridgeId, t.id] }), ownedBy("tqueues", t), index("tqueues_org_name").on(t.orgId, t.name)]);

/** The forecast of what starts next (`plan`, key `current`): one row per Bridge; its tickets are in `plan_tickets`. */
export const plans = pgTable("plans", {
  ...ownerColumns(),
  /** the intake pass whose picture this is (sent again only when the picture changed) */
  at: ts("at").notNull(),
  horizonS: doublePrecision("horizon_s").notNull(),
  lookahead: integer("lookahead").notNull(),
  placed: integer("placed").notNull(),
  /** the line stopped at its most tickets */
  cut: boolean("cut").notNull(),
  /** a later pass could not work out a forecast */
  old: boolean("old").notNull(),
  seenAt: ts("seen_at").notNull(),
}, (t) => [primaryKey({ name: "plans_pkey", columns: [t.bridgeId] }), ownedBy("plans", t)]);

/** One ready ticket of a Bridge's plan: its place in line (`position` null: not in line) and why it waits. Replaced whole with its plan. */
export const planTickets = pgTable("plan_tickets", {
  ...ownerColumns(),
  ticketId: integer("ticket_id").notNull(),
  project: text("project").notNull(),
  position: integer("position"),
  likelyHost: text("likely_host"),
  wave: integer("wave"),
  etaS: integer("eta_s"),
  startsAt: ts("starts_at"),
  code: text("code"),
  reason: text("reason"),
}, (t) => [
  primaryKey({ name: "plan_tickets_pkey", columns: [t.bridgeId, t.ticketId] }),
  ownedBy("plan_tickets", t),
  index("plan_tickets_org_position").on(t.orgId, t.position, t.bridgeId, t.ticketId),
]);

/**
 * Every record a Bridge sent through `/connect/v1/sync` (`torca.cloud/1`), as sent: the `rev` decides whether a
 * repeated record is written again, and kinds without a table of their own (`ticket_text`, `project`, `quota`, …)
 * live only here. Kinds with a table (host, queue, ticket, run, sample; pause and budget in sync_state) are also
 * written there by src/ingest/. Unknown kinds are not stored.
 */
export const records = pgTable("records", {
  ...ownerColumns(),
  kind: text("kind").notNull(),
  key: text("key").notNull(),
  rev: text("rev").notNull(),
  asOf: ts("as_of").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  seenAt: ts("seen_at").notNull(),
}, (t) => [primaryKey({ name: "records_pkey", columns: [t.bridgeId, t.kind, t.key] }), ownedBy("records", t)]);

/** The copied tables, in one list: a new epoch clears them per Bridge. */
export const COPIED_TABLES = ["sync_state", "hosts", "routes", "tickets", "runs", "log_lines", "run_logs", "log_chunks", "events", "samples", "records", "tqueues", "plans", "plan_tickets"] as const;

/* ---------- ingest's own bookkeeping ---------- */

/**
 * One row per Bridge that has said `hello`: the epoch its copy belongs to and the connector instance that sends.
 * A new epoch clears the Bridge's copied rows (COPIED_TABLES) and starts again; this row stays.
 */
export const ingestState = pgTable("ingest_state", {
  ...ownerColumns(),
  epoch: text("epoch").notNull(),
  /** the connector instance now sending; cleared by `bye` */
  instanceId: text("instance_id"),
  /** `policy.share` of the last `hello` (sections shared besides state, e.g. "logs"); null = not said */
  share: text("share").array(),
  /** `torca_version` of the last `hello`: which records to expect (a plan needs torca 1.5.4, queues a later one) */
  torcaVersion: text("torca_version"),
  /**
   * `policy.requests` of the last `hello`: the sorted names of the requests the Bridge runs now; null = it did not say
   * (torca 1.5 or older: then `host_actions` true means `pause_host` and `resume_host`, src/server/requests.ts)
   */
  requests: text("requests").array(),
  hostActions: boolean("host_actions"),
  updatedAt: ts("updated_at").notNull(),
}, (t) => [primaryKey({ name: "ingest_state_pkey", columns: [t.bridgeId] }), ownedBy("ingest_state", t)]);

/** Calls per connection token in the current minute (60 allowed), shared by every server instance. */
export const ingestRate = pgTable("ingest_rate", {
  tokenId: uuid("token_id").primaryKey().references(() => connectionTokens.id, { onDelete: "cascade" }),
  windowStart: ts("window_start").notNull(),
  calls: integer("calls").notNull(),
});

/* ---------- owned by the app ---------- */

/**
 * Signed requests for a Bridge (src/server/requests.ts; protocol "Requests"). The app writes a row, signed, in state
 * `waiting`; ingest sends `signed` in `sync_answer.requests` (from `not_before` until a result or the end of life)
 * and writes only `state`, `result`, `sent_at` and `finished_at`. The app changes only `waiting` to `undone`. `signed` is the exact text that is sent: the canonical JSON of
 * the whole request, signature included; never rebuilt from the other columns.
 */
export const REQUEST_STATES = ["waiting", "sent", "done", "refused", "failed", "unknown", "expired", "undone"] as const;
export const requests = pgTable("requests", {
  ...ownerColumns(),
  id: text("id").notNull(),
  name: text("name").notNull(),
  args: jsonb("args").$type<Record<string, unknown>>().notNull(),
  expect: jsonb("expect").$type<Record<string, unknown>>().notNull(),
  /** the user id of who asked (`created_by` is `cloud:<this>`) */
  askedBy: text("asked_by").notNull(),
  createdAt: ts("created_at").notNull(),
  notBefore: ts("not_before"),
  expiresAt: ts("expires_at").notNull(),
  signed: text("signed").notNull(),
  state: text("state").notNull().default("waiting"),
  /** `{ result, refusal, finished_at }` as the Bridge reported them */
  result: jsonb("result").$type<Record<string, unknown>>(),
  sentAt: ts("sent_at"),
  finishedAt: ts("finished_at"),
  /** the request this one undoes, when it is an Undo */
  undoes: text("undoes"),
}, (t) => [
  primaryKey({ name: "requests_pkey", columns: [t.id] }),
  ownedBy("requests", t),
  index("requests_bridge_open").on(t.bridgeId, t.state, t.createdAt),
  index("requests_org_created").on(t.orgId, t.createdAt, t.id),
]);
export type RequestRow = typeof requests.$inferSelect;

/**
 * Someone has a run's log open (story R3-INGLOGS, spec §3.5): one row per watched run, renewed by every poll of the
 * log route with a 30 s life (src/server/watch.ts). While a Bridge has a live watch, `sync` and `hello` answer
 * `log:<job key>` topics and a 3 s interval; a chunk of a run nobody watches any more is answered with `stop`.
 */
export const logWatches = pgTable("log_watches", {
  ...ownerColumns(),
  jobKey: text("job_key").notNull(),
  expiresAt: ts("expires_at").notNull(),
}, (t) => [primaryKey({ name: "log_watches_pkey", columns: [t.bridgeId, t.jobKey] }), ownedBy("log_watches", t)]);

/* ---------- accounts (better-auth, src/auth/auth.ts) ---------- */

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** better-auth needs an address; this app sends no mail and fills in `<user id>@users.invalid` */
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** the user ID someone signs in with, lower case; `display_username` keeps it as typed */
  username: text("username").unique(),
  displayUsername: text("display_username"),
  /** `admin` or `member` */
  role: text("role").notNull().default("member"),
  banned: boolean("banned").default(false),
  banReason: text("ban_reason"),
  banExpires: ts("ban_expires"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  expiresAt: ts("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  impersonatedBy: text("impersonated_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("sessions_user").on(t.userId)]);

export const accounts = pgTable("accounts", {
  id: text("id").primaryKey(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  /** the password's scrypt hash */
  password: text("password"),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: ts("access_token_expires_at"),
  refreshTokenExpiresAt: ts("refresh_token_expires_at"),
  scope: text("scope"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("accounts_user").on(t.userId)]);

export const verifications = pgTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("verifications_identifier").on(t.identifier)]);
