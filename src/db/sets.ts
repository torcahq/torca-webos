/**
 * Reads of the copy by where tickets came from and the sets they belong to (group, release). Plain relative imports
 * only: the database tests run this file directly with Node; src/live/data.ts wraps each function in withWorkspace().
 */
import { eq, inArray, isNotNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { capped, decodeCursor, keysetPage, likeEscape, PAGE_MAX, type KeyPart, type Page, type Total } from "./paging.ts";
import { tickets } from "./schema.ts";
import type { Workspace } from "./workspace.ts";

/** What narrows the ticket list besides state and project: where tickets came from and the sets they belong to. */
export type TicketFilter = { source?: string; sourceType?: string; group?: string; release?: string; bridge?: string; /** the queues a name stands for (one per Bridge); an empty list matches nothing */ queues?: { bridgeId: string; id: string }[] };
export const ticketConditions = (f: TicketFilter): (SQL | undefined)[] => [
  f.source ? eq(tickets.sourceSystem, f.source) : undefined,
  f.sourceType ? eq(tickets.sourceType, f.sourceType) : undefined,
  f.group ? eq(tickets.group, f.group) : undefined,
  f.release ? eq(tickets.release, f.release) : undefined,
  f.bridge ? eq(tickets.bridgeId, f.bridge) : undefined,
  f.queues ? (f.queues.length ? sql`(${sql.join(f.queues.map((q) => sql`(${tickets.bridgeId} = ${q.bridgeId} and ${tickets.queue} = ${q.id})`), sql` or `)})` : sql`false`) : undefined,
];

/** Source systems and types are few by nature; past this many a filter shows the first ones and says so. */
export const FILTER_VALUES = 200;
/**
 * The values that exist for each filter in the chosen project (a filter with none is not shown). Groups and releases
 * can run into the thousands: for them only whether any exists; the picker searches them on demand (setRows with `q`).
 */
export async function filterValues({ db, of }: Workspace, project?: string) {
  const inProject = project ? eq(tickets.project, project) : undefined;
  const distinct = async (col: AnyPgColumn) =>
    (await db.selectDistinct({ v: col }).from(tickets).where(of(tickets, inProject, isNotNull(col))).orderBy(col).limit(FILTER_VALUES + 1)).map((r) => r.v as string);
  const any = async (col: AnyPgColumn) => (await db.select({ one: sql`1` }).from(tickets).where(of(tickets, inProject, isNotNull(col))).limit(1)).length > 0;
  const [source, sourceType, group, release] = await Promise.all([distinct(tickets.sourceSystem), distinct(tickets.sourceType), any(tickets.group), any(tickets.release)]);
  return { source: source.slice(0, FILTER_VALUES), sourceType: sourceType.slice(0, FILTER_VALUES), sourceMore: source.length > FILTER_VALUES || sourceType.length > FILTER_VALUES, group, release };
}

export type SetKind = "group" | "release";
export type SetRow = {
  kind: SetKind;
  key: string;
  bridgeId: string;
  bridgeName: string;
  /** "m": tickets of the set that are not cancelled */
  tickets: number;
  /** "n": tickets in state done */
  done: number;
  cancelled: number;
  byState: Record<string, number>;
  /** sum over ALL tickets of the set, cancelled included; null when none has a cost */
  costUsd: number | null;
  ticketsWithCost: number;
  /** tickets with a PR that are neither done nor cancelled */
  openPrs: number;
  projects: string[];
  updatedAt: Date;
};

/** Keys among `keys` that more than one Bridge of the workspace uses: their links must name the Bridge. */
export async function sharedSetKeys({ db, of }: Workspace, kind: SetKind, keys: string[]): Promise<Set<string>> {
  const col = kind === "group" ? tickets.group : tickets.release;
  if (!keys.length) return new Set();
  const rows = await db.select({ k: col }).from(tickets).where(of(tickets, inArray(col, [...new Set(keys)]))).groupBy(col).having(sql`count(distinct ${tickets.bridgeId}) > 1`);
  return new Set(rows.map((r) => r.k as string));
}

/** Most sets on one page (the paging rule of ./paging.ts). Kept under its old name for the callers that import it. */
export const SET_LIMIT = PAGE_MAX;
const SET_COLUMN: Record<SetKind, string> = { group: "grp", release: "release" };

export type SetQuery = {
  kind: SetKind | SetKind[];
  project?: string;
  key?: string;
  bridge?: string;
  /** words in the key, anywhere, case-insensitive; `%` and `_` taken literally */
  q?: string;
  cursor?: string;
  limit?: number;
};

/** Newest change first, then kind, key and Bridge (one set = one kind, key and Bridge): no two sets tie. */
const SET_KEY_TYPES = ["timestamptz", "text", "text", "uuid"] as const;

/**
 * Groups and releases with their counts, computed in SQL over every ticket of the set (never over a page of tickets),
 * a page at a time: the aggregate is ordered and cut by its own key in the database. Counting rule: m = not cancelled,
 * n = done, cancelled apart; cost sums all of them. A set is one key on one Bridge: the same key on two Bridges of the
 * workspace gives two rows. With a project, only that project's tickets count.
 */
export async function setRows(ws: Workspace, o: SetQuery): Promise<Page<SetRow> & { rows: SetRow[]; more: boolean; total: Total }> {
  const { db, id } = ws;
  const kinds = Array.isArray(o.kind) ? o.kind : [o.kind];
  const limit = o.limit ?? SET_LIMIT;
  const cursor = decodeCursor(o.cursor, "sets", [...SET_KEY_TYPES]);
  const q = o.q ? `%${likeEscape(o.q)}%` : undefined;
  // every ticket that names a set of a wanted kind, once per kind it names
  const src = sql.join(
    kinds.map((kind) => {
      const col = sql.raw(`t.${SET_COLUMN[kind]}`);
      return sql`select ${kind}::text as kind, t.bridge_id, ${col} as k, t.state, t.project, t.cost_usd, t.pr_url, t.updated_at
        from tickets t
        where t.org_id = ${id} and ${col} is not null ${ws.andBridge(sql`t.bridge_id`)}
          ${o.project ? sql`and t.project = ${o.project}` : sql``}
          ${o.key !== undefined ? sql`and ${col} = ${o.key}` : sql``}
          ${o.bridge ? sql`and t.bridge_id = ${o.bridge}::uuid` : sql``}
          ${q ? sql`and ${col} ilike ${q}` : sql``}`;
    }),
    sql` union all `,
  );
  const sets = sql`
    with src as (${src}),
    per_state as (
      select kind, bridge_id, k, state, count(*)::int as n, sum(cost_usd) as cost, count(cost_usd)::int as cost_n,
             count(*) filter (where pr_url is not null and state not in ('done', 'cancelled'))::int as prs, max(updated_at) as up
      from src group by kind, bridge_id, k, state
    ), projects as (
      select kind, bridge_id, k, array_agg(distinct project order by project) as projects from src group by kind, bridge_id, k
    ), sets as (
      select s.kind, s.bridge_id, b.name as bridge_name, s.k as key,
             (sum(s.n) filter (where s.state <> 'cancelled'))::int as tickets,
             (coalesce(sum(s.n) filter (where s.state = 'done'), 0))::int as done,
             (coalesce(sum(s.n) filter (where s.state = 'cancelled'), 0))::int as cancelled,
             jsonb_object_agg(s.state, s.n) as by_state,
             sum(s.cost) as cost, (sum(s.cost_n))::int as cost_n, (sum(s.prs))::int as open_prs,
             p.projects, max(s.up) as updated_at
      from per_state s
      join projects p on p.kind = s.kind and p.bridge_id = s.bridge_id and p.k = s.k
      join bridges b on b.id = s.bridge_id and b.org_id = ${id}
      group by s.kind, s.bridge_id, b.name, s.k, p.projects
    )`;
  type Raw = {
    kind: SetKind; bridge_id: string; bridge_name: string; key: string; tickets: number; done: number; cancelled: number; by_state: Record<string, number>;
    cost: number | null; cost_n: number; open_prs: number; projects: string[]; updated_at: Date; sort_at: string;
  };
  const parts: KeyPart[] = [
    { expr: sql`updated_at`, type: "timestamptz" },
    { expr: sql`kind`, type: "text" },
    { expr: sql`key`, type: "text" },
    { expr: sql`bridge_id`, type: "uuid" },
  ];
  const page = await keysetPage<Raw>({
    list: "sets",
    parts,
    cursor,
    limit,
    keyOf: (r) => [r.sort_at, r.kind, r.key, r.bridge_id],
    fetch: async (k, order, n) =>
      (await db.execute<Raw>(sql`${sets}
        select *, to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as sort_at from sets
        ${k ? sql`where ${k}` : sql``}
        order by ${order} limit ${n}`)).rows,
    countBefore: async (k) => Number((await db.execute<{ n: number }>(sql`${sets} select count(*)::int as n from sets where ${k}`)).rows[0].n),
  });
  const totalN = Number((await db.execute<{ n: number }>(sql`with src as (${src}) select count(*)::int as n from (select distinct kind, bridge_id, k from src) x`)).rows[0].n);
  const rows = page.rows.map((r) => ({
    kind: r.kind,
    key: r.key,
    bridgeId: r.bridge_id,
    bridgeName: r.bridge_name,
    tickets: Number(r.tickets ?? 0),
    done: Number(r.done),
    cancelled: Number(r.cancelled),
    byState: r.by_state,
    costUsd: r.cost === null ? null : Number(r.cost),
    ticketsWithCost: Number(r.cost_n),
    openPrs: Number(r.open_prs),
    projects: r.projects,
    updatedAt: new Date(r.updated_at),
  }));
  return { ...page, rows, more: page.next !== null, total: capped(totalN) };
}
