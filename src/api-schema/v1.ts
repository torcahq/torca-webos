/**
 * App API v1: the read side of the contract between the torca UI screens and their backend.
 *
 * The handlers in src/app/api/app/v1 serve it from the local Postgres copy. JSON rules: snake_case names, ISO 8601 times in UTC, money as numbers
 * in USD, ids as torca gives them. Every response carries `as_of`: when the copy was made (null before the first copy).
 *
 * Versioning: within v1 changes are additive only (new endpoints, new fields, new words in plain-string fields such
 * as states). Renaming, removing or retyping a field, or a new enum word, needs /api/app/v2. See the v1 README.
 *
 * Plain imports only (zod): `node --test` loads this file directly.
 */
import { z } from "zod";

/* ---------- building blocks ---------- */

/** ISO 8601 date-time, as `Date.toISOString()` writes it. */
export const IsoTime = z.iso.datetime({ offset: true });
/** Money in US dollars. */
export const Usd = z.number().nonnegative();
const Count = z.number().int().nonnegative();
/** Copy time of the data in this response; null before the Bridge's first push. */
const AsOf = IsoTime.nullable();
/** The project filter the response applies; null = all projects. */
const ProjectFilter = z.string().nullable();

/** Steps of the stage track (src/ui/kit StageTrack). The copy only yields claimed … publishing for active runs. */
export const Stage = z.enum(["queued", "claimed", "preparing", "agent", "verifying", "publishing", "in review", "merged"]);

export const ErrorBody = z.object({
  error: z.object({
    /** bad_request (400), unauthorized (401: not signed in), forbidden (403: signed in, not on the access list),
     * not_found (404), schema_drift (500: the data no longer fits this contract), unavailable (503) */
    code: z.enum(["bad_request", "unauthorized", "forbidden", "not_found", "schema_drift", "unavailable"]),
    message: z.string(),
  }),
});

/**
 * Paging, the same on every paged list (added within v1; the older fields `limit` and `more` stay). Lists page by keyset:
 * pass `cursor=<next_cursor>` for the next page or `cursor=<prev_cursor>` for the one before, with the same filters.
 * `limit` takes 1 … 100 (default 100). A cursor that does not decode or belongs to another list is a 400; a cursor
 * only ever narrows a query that is already scoped to the caller's workspace and filters.
 */
export const Paging = {
  /** cursor of the next (older) page; null = this is the last page */
  next_cursor: z.string().nullable().optional(),
  /** cursor of the page before; null = this is the first page */
  prev_cursor: z.string().nullable().optional(),
  /** 1-based place of the first row in the whole list; null when the page is empty or the place is past 10,000 */
  start: Count.nullable().optional(),
  /** rows that match the filters and search, over every page; `exact: false` = "more than `count`" */
  matching: z.object({ count: Count, exact: z.boolean() }).nullable().optional(),
};

/* ---------- sync (freshness) ---------- */

export const Sync = z.object({
  /** live: pushed within the stale window (two push intervals + 60 s) and the last push worked; offline: older or failed; waiting: no copy yet */
  state: z.enum(["live", "offline", "waiting"]),
  bridge: z.string().nullable(),
  synced_at: AsOf,
  /** seconds between the copy and this response */
  age_s: Count.nullable(),
  /** how long the last push took to store */
  took_ms: Count.nullable(),
  /** first line of the last pass's error, if it failed */
  last_error: z.string().nullable(),
  error_at: IsoTime.nullable(),
  /** the copy hit a size limit and lacks some rows */
  truncated: z.boolean(),
  budgets_at: IsoTime.nullable(),
});

/* ---------- tickets ---------- */

/** Where a ticket came from in a tracker. Free text: no system, type or key is special. */
export const TicketSource = z.object({
  system: z.string().nullable(),
  id: z.string().nullable(),
  key: z.string().nullable(),
  type: z.string().nullable(),
  /** the key of the parent item in the tracker */
  parent: z.string().nullable(),
  /** a web link (http or https, no credentials); null when the Bridge sent none or one that is not */
  url: z.string().nullable(),
  /** the version of the ticket text in the tracker */
  rev: z.string().nullable(),
});

export const Ticket = z.object({
  id: z.number().int(),
  /** ready, running, in_review, blocked, held, done, cancelled, … (open set) */
  state: z.string(),
  title: z.string(),
  project: z.string(),
  priority: z.number().int().nullable(),
  tier: z.string().nullable(),
  size: z.string().nullable(),
  runs: Count,
  attempts: Count,
  external_ref: z.string().nullable(),
  after_ids: z.array(z.number().int()),
  branch: z.string().nullable(),
  pr_url: z.string().nullable(),
  /** the pull request's state: open, draft, merged, closed or conflict; null = no pull request (from the ticket and its landing data) */
  pr_state: z.enum(["open", "draft", "merged", "closed", "conflict"]).nullable(),
  cost_usd: Usd.nullable(),
  flags: z.array(z.string()),
  /** null when the Bridge sent no source fields (older Bridges send none) */
  source: TicketSource.nullable(),
  /** the one-level group the ticket belongs to (for example a story); null = none */
  group: z.string().nullable(),
  release: z.string().nullable(),
  created_at: IsoTime,
  updated_at: IsoTime,
});

export const ProjectCount = z.object({ project: z.string(), tickets: Count });

export const TicketList = z.object({
  as_of: AsOf,
  project: ProjectFilter,
  /** the state filter; null = all states */
  state: z.string().nullable(),
  /** the filters `group`, `release`, `source` (source system), `source_type` and `bridge`; null = not filtered */
  group: z.string().nullable(),
  release: z.string().nullable(),
  source: z.string().nullable(),
  source_type: z.string().nullable(),
  bridge: z.string().nullable(),
  /** the search: ticket number (`126` or `#126`), source key or external ref (anywhere, any case), or all words in the title */
  q: z.string().nullable().optional(),
  /** tickets per state, in the chosen project, filters and search (not narrowed by `state` or the page) */
  counts: z.record(z.string(), Count),
  total: Count,
  /** every project in the copy, most tickets first (for the project picker) */
  projects: z.array(ProjectCount),
  /** newest change first (ties: Bridge id, ticket id, both descending), at most `limit` */
  tickets: z.array(Ticket),
  /** the page size asked for: 1 … 100 */
  limit: Count,
  /** there is a next page (`next_cursor`) */
  more: z.boolean(),
  ...Paging,
  /** tickets of this list that changed after page 1 was read: they moved up to page 1 and do not show on later pages */
  changed_since_start: Count.optional(),
});

/* ---------- groups and releases ---------- */

/**
 * A group or a release: the tickets that name it. Counting rule: `tickets` ("m") counts the tickets that are not
 * cancelled, `done` ("n") those in state done, `cancelled` apart; `by_state` holds every ticket of the set; `cost_usd`
 * sums every ticket of the set, cancelled included. A set is one key on one Bridge: the same key on two Bridges is two
 * entries. Counts are over the tickets torca has received; the tracker may have more.
 */
export const TicketSet = z.object({
  kind: z.enum(["group", "release"]),
  key: z.string(),
  bridge_id: z.uuid(),
  bridge: z.string(),
  tickets: Count,
  done: Count,
  cancelled: Count,
  by_state: z.record(z.string(), Count),
  /** null when no ticket of the set has a cost */
  cost_usd: Usd.nullable(),
  tickets_with_cost: Count,
  /** tickets with a pull request that are neither done nor cancelled */
  open_prs: Count,
  projects: z.array(z.string()),
  updated_at: IsoTime,
});

export const GroupList = z.object({
  as_of: AsOf,
  /** with a project, only that project's tickets are counted */
  project: ProjectFilter,
  /** null = groups and releases */
  kind: z.enum(["group", "release"]).nullable(),
  key: z.string().nullable(),
  bridge: z.string().nullable(),
  /** search in the key: anywhere, any case */
  q: z.string().nullable().optional(),
  /** newest change first (ties: kind, key, Bridge id, all descending), at most `limit` (1 … 100) */
  groups: z.array(TicketSet),
  limit: Count,
  /** there is a next page (`next_cursor`) */
  more: z.boolean(),
  ...Paging,
});

/* ---------- runs ---------- */

export const Run = z.object({
  job_key: z.string(),
  run_id: z.string(),
  ticket_id: z.number().int().nullable(),
  /** title and state of the run's ticket */
  title: z.string().nullable(),
  ticket_state: z.string().nullable(),
  project: z.string().nullable(),
  /** "r1", "r2", … from the job key */
  attempt: z.string().nullable(),
  runner: z.string().nullable(),
  route: z.string().nullable(),
  host: z.string().nullable(),
  /** Prefect state: running, pending, scheduled, completed, failed, crashed, cancelled, … (open set) */
  state: z.string(),
  /** not finished in Prefect yet */
  active: z.boolean(),
  /** torca JobPhase while the run is active */
  phase: z.string().nullable(),
  stage: Stage.nullable(),
  started_at: IsoTime.nullable(),
  /** run time of a finished run; for an active run count from `started_at` */
  duration_s: Count.nullable(),
  run_url: z.string().nullable(),
});

export const RunList = z.object({
  as_of: AsOf,
  project: ProjectFilter,
  /** the ticket filter; null = all tickets */
  ticket: z.number().int().nullable(),
  /** the host filter; null = all hosts */
  host: z.string().nullable().optional(),
  /** newest first by start time (a run not started yet: when the copy first saw it; ties: Bridge id, job key), at most `limit` (1 … 100) */
  runs: z.array(Run),
  limit: Count,
  /** there is a next page (`next_cursor`) */
  more: z.boolean(),
  ...Paging,
});

export const LogLine = z.object({
  n: Count,
  ts: IsoTime,
  level: z.string(),
  message: z.string(),
});

export const RunDetail = z.object({
  as_of: AsOf,
  run: Run,
  ticket: Ticket.nullable(),
  /** every run of the same ticket, oldest first (this one included) */
  attempts: z.array(z.object({ job_key: z.string(), state: z.string(), started_at: IsoTime.nullable() })),
  log: z.object({
    /** when the log was last copied; null = not copied */
    fetched_at: IsoTime.nullable(),
    /** the run had ended when the log was copied; it will not change */
    final: z.boolean(),
    /** where the full log is on the host */
    host_log_path: z.string().nullable(),
    lines: z.array(LogLine),
  }),
});

/**
 * GET /api/app/v1/runs/{job_key}/log?after=<offset> — the run's live log from the chunks the Bridge sent: only
 * contiguous lines; without `after`, the last 200. Each read renews the run's watch for 30 s.
 */
export const RunLog = z.object({
  /** when the newest chunk arrived; null = none yet */
  as_of: AsOf,
  job_key: z.string(),
  /** waiting for the Bridge · live · run ended · logs not shared · not_heard (lines held, Bridge silent 30 s) · queued (8 live already) */
  state: z.enum(["waiting", "live", "ended", "not_shared", "not_heard", "queued"]),
  /** when the Bridge was last heard from; null = never */
  heard_at: IsoTime.nullable(),
  /** the first line held */
  first: Count,
  /** chunks arrive now (Bridge heard from in the last 30 s, run not ended) */
  live: z.boolean(),
  /** the Bridge sent the run's last line */
  end: z.boolean(),
  /** contiguous lines held */
  held: Count,
  /** ask with after=<next> for what follows */
  next: Count,
  /** n = index in the run's log; a jump in n is a part the copy does not hold */
  lines: z.array(z.object({ n: Count, text: z.string() })),
  /** line n and those after it (to the next mark) reached the app at `at`; null = sent after the run, time unknown */
  marks: z.array(z.object({ n: Count, at: IsoTime.nullable() })),
});

/* ---------- hosts and routes ---------- */

export const Runner = z.object({
  name: z.string(),
  available: z.boolean(),
  authenticated: z.boolean().nullable(),
  auth_failed_at: IsoTime.nullable(),
  /** the runner's own version and kind, as the worker reports them; null = not reported */
  version: z.string().nullable(),
  type: z.string().nullable(),
});

const Pct = z.number().min(0).max(100);

/** A worker's effective settings (`host.toml` over defaults), as it reports them; null values are "not reported". */
export const HostSettings = z.object({
  limit: Count,
  slots_mode: z.string().nullable(),
  busy_above_pct: z.number().nullable(),
  resume_below_pct: z.number().nullable(),
  min_free_disk_gb: z.number().nullable(),
  min_free_ram_gb: z.number().nullable(),
  start_step: Count.nullable(),
  start_settle_s: Count.nullable(),
  capabilities: z.array(z.string()),
  allowed_repos: z.array(z.string()),
  /** names of the settings `host.toml` sets; every other setting is the default */
  from_file: z.array(z.string()),
});

export const Host = z.object({
  name: z.string(),
  /**
   * Status word: offline, not logged in, paused, no new work, running, idle. One word, `paused`, for every worker held
   * back on purpose: paused by a person, paused by torca, or draining; `why` says which. The value `draining` stays in
   * the list and the field `draining` stays, so that existing clients do not break, but `status` no longer says
   * `draining`: a draining worker says `paused`. Use `draining` to tell a drain from a pause.
   */
  status: z.enum(["offline", "not logged in", "draining", "paused", "no new work", "running", "idle"]),
  /** the Bridge the worker reports through; two Bridges can have a worker of the same name */
  bridge_id: z.uuid(),
  /** why a host that reports takes no work, such as "low memory", with the host's own detail; null while it takes work */
  reason: z.object({ text: z.string(), detail: z.string().nullable() }).nullable(),
  accepting: z.boolean(),
  draining: z.boolean(),
  stale: z.boolean(),
  slots_used: Count,
  /** slots in effect now */
  slots_limit: Count,
  /** the configured maximum of slots (`slots_max`, else its `settings.limit`); null when the worker reports neither */
  slots_max: Count.nullable(),
  /** use of the whole machine at its last report, in percent; null = not reported */
  cpu_pct: Pct.nullable(),
  mem_pct: Pct.nullable(),
  memory_free_gb: z.number().nullable(),
  memory_total_gb: z.number().nullable(),
  /** the worker's own verdict that it is too busy for a new job; null = not reported */
  busy: z.boolean().nullable(),
  busy_reason: z.string().nullable(),
  /**
   * One line, from what the worker reported only: why it takes no work, or that it has fewer slots in effect than its
   * maximum. null while it takes work with all its slots.
   */
  why: z.string().nullable(),
  /** null until the worker's Bridge is upgraded to one that sends settings */
  settings: HostSettings.nullable(),
  scratch_free_gb: z.number().nullable(),
  /** age of the host's own report when the copy was made */
  report_age_s: Count.nullable(),
  /** the worker's clock at its last report; null = not reported. `status` is "offline" when this is over 90 s old at the time of the request. */
  report_at: IsoTime.nullable(),
  /** torca version on the worker; null = not reported */
  version: z.string().nullable(),
  disk_total_gb: z.number().nullable(),
  runners: z.array(Runner),
  /** the commands its routes need: all present, or which are missing; null when the host reports no such check */
  tools: z.object({ ok: z.boolean(), text: z.string() }).nullable(),
  seen_at: IsoTime,
});

export const HostList = z.object({
  as_of: AsOf,
  /** slots of hosts that report (not stale) */
  slots: z.object({ used: Count, total: Count, hosts_reporting: Count }),
  /** problems first (offline, not logged in, paused, no new work), then by name */
  hosts: z.array(Host),
});

export const Route = z.object({
  route: z.string(),
  /** runs submitted to this route that no worker has started */
  unstarted: Count,
  seen_at: IsoTime,
});

/* ---------- limits: budgets, pauses, routes ---------- */

export const Budget = z.object({
  scope: z.string(),
  window: z.string(),
  jobs: Count,
  max_jobs: Count.nullable(),
  usd: Usd,
  max_usd: Usd.nullable(),
  window_start: IsoTime,
  window_end: IsoTime,
  reached: z.boolean(),
  resumes_at: IsoTime.nullable(),
});

/** A pause as torca reports it; torca may add fields, which pass through. */
export const Pause = z.looseObject({
  scope: z.string().optional(),
  reason: z.string().optional(),
  since: IsoTime.optional(),
  until: IsoTime.nullable().optional(),
});

export const Limits = z.object({
  as_of: AsOf,
  /** when torca's budgets were last read (once a minute) */
  budgets_at: IsoTime.nullable(),
  budgets: z.array(Budget),
  pauses: z.array(Pause),
  routes: z.array(Route),
});

/* ---------- events ---------- */

export const Event = z.object({
  /** "events" (Bridge events) or "ticket_events"; (source, id) is the key */
  source: z.enum(["events", "ticket_events"]),
  id: z.number().int(),
  ts: IsoTime,
  /** flag, state, link, comment, claim, job.submitted, job.finished, … (open set) */
  kind: z.string(),
  ticket_id: z.number().int().nullable(),
  job_key: z.string().nullable(),
  created_by: z.string().nullable(),
  body: z.string().nullable(),
  data: z.record(z.string(), z.unknown()),
});

export const EventList = z.object({
  as_of: AsOf,
  project: ProjectFilter,
  /** kind filter; empty = all kinds */
  kinds: z.array(z.string()),
  before: IsoTime.nullable(),
  /** the ticket filter; null = all tickets */
  ticket: z.number().int().nullable().optional(),
  /** newest first (ties: Bridge id, source, id, all descending), at most `limit` (1 … 100) */
  events: z.array(Event),
  limit: Count,
  /** older: pass as `before` for the next page; null = no older events. New clients use `next_cursor`. */
  next_before: IsoTime.nullable(),
  ...Paging,
});

export const TicketDetail = z.object({
  as_of: AsOf,
  ticket: Ticket,
  /** runs of this ticket, newest first, at most 100; all of them page through /runs?ticket= */
  runs: z.array(Run),
  /** the ticket's events, newest first, at most 100; all of them page through /events?ticket= */
  events: z.array(Event),
  /** runs and events of this ticket in all (counted up to 10,000) */
  runs_total: Count.optional(),
  events_total: Count.optional(),
  /**
   * The ticket's text, markdown written by people and agents (untrusted: never render it as HTML). Only this endpoint
   * carries it; lists never do. `text_shared` false = the Bridge does not share ticket text (both fields are then null,
   * whatever an older copy held); `body` null = the Bridge has not sent the text yet; `summary_md` null = no summary.
   */
  text_shared: z.boolean(),
  body: z.string().nullable(),
  summary_md: z.string().nullable(),
  /** the ticket's queue (`tqueue`); null when the Bridge sends no queues (torca before 1.6) */
  queue: z.object({ id: z.string(), name: z.string() }).nullable().optional(),
  /**
   * Its entry in the Bridge's plan (what starts next): `position` null = ready but not in line, `reason` why it waits
   * as the Bridge wrote it (text). The machine and the start are a forecast. null: not in the plan, or no plan.
   */
  /**
   * What this page shows, sent back with a request (Approve, Hold, priority, move) so the server can refuse when the
   * stored ticket is no longer what was shown: its Bridge, state, `updated_at` and the digest of its text.
   */
  shown: z.object({ bridge_id: z.string(), state: z.string(), changed_at: IsoTime, digest: z.string().nullable() }).optional(),
  place: z
    .object({ position: Count.nullable(), likely_host: z.string().nullable(), starts_at: IsoTime.nullable(), reason: z.string().nullable(), plan_at: IsoTime, plan_old: z.boolean() })
    .nullable()
    .optional(),
});

/* ---------- ticket queues ---------- */

/** A ticket queue as `torca queue list` shows it (record `tqueue`). */
export const TicketQueue = z.object({
  id: z.string(),
  /** its address under /queues: the name, with `@<bridge_id>` when two Bridges have a queue of that name */
  page: z.string(),
  bridge_id: z.string(),
  name: z.string(),
  priority: z.string(),
  weight: Count,
  share_pct: z.number().nonnegative(),
  max_running: Count.nullable(),
  route: z.string().nullable(),
  default: z.boolean(),
  paused: z.boolean(),
  projects: z.array(z.string()),
  running: Count,
  ready: Count,
  held: Count,
  changed_at: IsoTime.nullable(),
  changed_by: z.string().nullable(),
  /** set while a deleted queue can still be restored (7 days) */
  deleted_at: IsoTime.nullable(),
  /** set while the queue is closed: nothing is lost, and a ticket added to it opens it again */
  closed_at: IsoTime.nullable(),
  old_names: z.record(z.string(), z.string()),
  /** what the queue is about (torca 1.10): sorted labels, at most 10; none from an older Bridge */
  tags: z.array(z.string()),
  /** counts of torca 1.10; null: the Bridge did not send them (shown as a dash, never 0) */
  in_review: Count.nullable(),
  blocked: Count.nullable(),
  stuck: Count.nullable(),
  /** `blocked` or `stuck` is above 0 */
  needs_attention: z.boolean(),
});

export const QueueList = z.object({
  as_of: AsOf,
  queues: z.array(TicketQueue),
});

/** What a queue is about and how far it has come, counted from its tickets (src/db/queue-view.ts). */
export const QueueSummary = z.object({
  /** the title of the queue's first ticket; null when it has none */
  about: z.string().nullable(),
  /** ticket count per state, cancelled ones included */
  by_state: z.record(z.string(), Count),
  /** the newest change of any of its tickets */
  last_change: IsoTime.nullable(),
  /** the tickets that need a person (stopped first, then held), at most 3 */
  needs: z.array(z.object({ id: z.number().int(), title: z.string(), state: z.string() })),
  /** the tickets not finished, in the order of the queue's page: needs you, running, in review, ready; at most 12 */
  open: z.array(z.object({ id: z.number().int(), title: z.string(), state: z.string(), project: z.string(), updated_at: IsoTime })),
});

export const QueueDetail = z.object({
  as_of: AsOf,
  queue: TicketQueue,
  summary: QueueSummary,
});

/* ---------- projects ---------- */

/** A project as the Bridge sends it (record `project`, section `state`): the values in effect and the counts. */
export const Project = z.object({
  bridge_id: z.string(),
  name: z.string(),
  /** the id of its queue (`tqueue`) and the queue's name */
  queue: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
  /** `weight` in torca: the project's share of its queue */
  weight: Count.nullable(),
  /** null: no limit (or the Bridge does not share the section `state`, see has_state) */
  max_running: Count.nullable(),
  running: Count.nullable(),
  ready: Count.nullable(),
  held: Count.nullable(),
  set_by: z.string().nullable(),
  set_at: z.string().nullable(),
  digest: z.string().nullable(),
  has_state: z.boolean(),
});

export const ProjectDetail = z.object({
  as_of: AsOf,
  project: Project,
  /** the repository's clone address (never a credential), its default base branch and its publisher; null: not sent */
  address: z.string().nullable(),
  base_branch: z.string().nullable(),
  publisher: z.string().nullable(),
  /** its first tickets in the line (the plan), in order */
  line: z.array(z.object({ id: z.number().int(), title: z.string(), position: z.number().int().nullable(), starts_at: IsoTime.nullable() })),
  /** its latest changes: the Bridge's events that name it, newest first */
  history: z.object({ total: Count, rows: z.array(z.object({ at: IsoTime, kind: z.string(), by: z.string().nullable(), changed: z.array(z.string()) })) }),
});
export type ProjectT = z.infer<typeof Project>;
export type ProjectDetailT = z.infer<typeof ProjectDetail>;


/* ---------- overview ---------- */

export const Overview = z.object({
  as_of: AsOf,
  project: ProjectFilter,
  sync: Sync,
  kpis: z.object({
    slots: z.object({ used: Count, total: Count, hosts_reporting: Count, hosts: Count }),
    waiting: z.object({ ready_tickets: Count, unstarted_runs: Count }),
    needs_you: z.object({ tickets: Count }),
    runs_today: z.object({ since: IsoTime, total: Count, ok: Count, not_ok: Count }),
    /** cost of tickets that reached done or in review today; null when none has a cost */
    cost_today: z.object({ since: IsoTime, usd: Usd.nullable(), tickets: Count }),
  }),
  /** runs Prefect has not finished, oldest start first */
  running: z.array(Run),
  /** blocked or held tickets, newest change first, at most 20 (`kpis.needs_you.tickets` counts them all) */
  needs_you: z.array(Ticket),
  hosts: z.array(Host),
  /** the 8 newest runs */
  latest_runs: z.array(Run),
});

/* ---------- Bridges (workspace settings) ---------- */

/** A Bridge of the current workspace. Never carries a token: only the first 12 characters of the live one. */
export const Bridge = z.object({
  id: z.uuid(),
  name: z.string(),
  /** connected: said hello and not bye; offline: was seen, is not connected; never: no call yet */
  status: z.enum(["connected", "offline", "never"]),
  last_seen_at: IsoTime.nullable(),
  token_prefix: z.string().nullable(),
  token_created_at: IsoTime.nullable(),
  /** the live token was never used (an unused token ends 7 days after it was made) */
  token_unused: z.boolean(),
  last_used_at: IsoTime.nullable(),
  live_tokens: Count,
  created_at: IsoTime,
});

export const BridgeList = z.object({
  /** when the list was read (Bridges are the app's own data, not part of the copy) */
  as_of: AsOf,
  /** the caller may add Bridges and create, replace or revoke tokens (admin) */
  can_manage: z.boolean(),
  bridges: z.array(Bridge),
});

/** Endpoint → response schema. The fixture test and the README follow this table. */
export const ENDPOINTS = {
  overview: { path: "/api/app/v1/overview", schema: Overview },
  tickets: { path: "/api/app/v1/tickets", schema: TicketList },
  groups: { path: "/api/app/v1/groups", schema: GroupList },
  ticket: { path: "/api/app/v1/tickets/[id]", schema: TicketDetail },
  runs: { path: "/api/app/v1/runs", schema: RunList },
  run: { path: "/api/app/v1/runs/[key]", schema: RunDetail },
  runLog: { path: "/api/app/v1/runs/[key]/log", schema: RunLog },
  hosts: { path: "/api/app/v1/hosts", schema: HostList },
  limits: { path: "/api/app/v1/limits", schema: Limits },
  events: { path: "/api/app/v1/events", schema: EventList },
  bridges: { path: "/api/app/v1/bridges", schema: BridgeList },
  queues: { path: "/api/app/v1/queues", schema: QueueList },
  queue: { path: "/api/app/v1/queues/[id]", schema: QueueDetail },
  project: { path: "/api/app/v1/projects/[name]", schema: ProjectDetail },
} as const;

export type SyncT = z.infer<typeof Sync>;
export type TicketT = z.infer<typeof Ticket>;
export type TicketListT = z.infer<typeof TicketList>;
export type TicketSourceT = z.infer<typeof TicketSource>;
export type TicketSetT = z.infer<typeof TicketSet>;
export type GroupListT = z.infer<typeof GroupList>;
export type TicketDetailT = z.infer<typeof TicketDetail>;
export type RunT = z.infer<typeof Run>;
export type RunListT = z.infer<typeof RunList>;
export type RunDetailT = z.infer<typeof RunDetail>;
export type RunLogT = z.infer<typeof RunLog>;
export type HostT = z.infer<typeof Host>;
export type HostSettingsT = z.infer<typeof HostSettings>;
export type HostListT = z.infer<typeof HostList>;
export type RouteT = z.infer<typeof Route>;
export type BudgetT = z.infer<typeof Budget>;
export type PauseT = z.infer<typeof Pause>;
export type LimitsT = z.infer<typeof Limits>;
export type EventT = z.infer<typeof Event>;
export type EventListT = z.infer<typeof EventList>;
export type OverviewT = z.infer<typeof Overview>;
export type BridgeT = z.infer<typeof Bridge>;
export type BridgeListT = z.infer<typeof BridgeList>;
export type TicketQueueT = z.infer<typeof TicketQueue>;
export type QueueListT = z.infer<typeof QueueList>;
export type QueueDetailT = z.infer<typeof QueueDetail>;
export type QueueSummaryT = z.infer<typeof QueueSummary>;
export type ErrorBodyT = z.infer<typeof ErrorBody>;

/* ---------- signed requests to a Bridge (src/server/requests.ts) ---------- */

/** What the buttons of one Bridge may offer the caller: checked on the server for every request again. */
export const RequestOptions = z.object({
  /** a signing key is set: false = the app sends no requests (the torca commands are shown instead) */
  on: z.boolean(),
  bridge_id: z.string(),
  role: z.enum(["member", "admin"]),
  /** names the Bridge runs now, from its last hello */
  takes: z.array(z.string()),
  /** names this caller may ask of this Bridge now */
  may: z.array(z.string()),
  connected: z.boolean(),
  last_seen_at: IsoTime.nullable(),
  text_shared: z.boolean(),
  /** the Bridge's name when the workspace has several; null = the only one */
  bridge_name: z.string().nullable(),
});
export const RequestView = z.object({
  id: z.string(),
  name: z.string(),
  bridge_id: z.string(),
  state: z.enum(["waiting", "sent", "done", "refused", "failed", "unknown", "expired", "undone"]),
  created_at: IsoTime,
  not_before: IsoTime.nullable(),
  expires_at: IsoTime,
  finished_at: IsoTime.nullable(),
  code: z.string().nullable(),
  /** the Bridge's reason, as text (cut at 300 characters) */
  reason: z.string().nullable(),
  result: z.record(z.string(), z.unknown()).nullable(),
  undoes: z.string().nullable(),
});
export const RequestViews = z.object({ requests: z.array(RequestView) });
export type RequestOptionsT = z.infer<typeof RequestOptions>;
export type RequestViewT = z.infer<typeof RequestView>;
