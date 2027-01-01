/**
 * Made-up data for paging: tickets in groups and releases, events and runs, written in bulk by Postgres itself.
 * Used by test/db/paging.test.ts, scripts/explain-paging.ts and the browser check of the paged screens.
 *
 *   node scripts/seed-paging.ts <owner database url> [tickets=2500] [groups=700] [events=20000] [runs=3000] [org=default]
 *
 * Every Bridge it makes is named "Seed …"; rerunning it adds another set of Bridges. Nothing here is real data.
 * Plain relative imports only: Node runs this file directly.
 */
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

export type Seed = { tickets: number; groups: number; events: number; runs: number; org: string; bridges?: number; base?: string };

/** Makes `bridges` Bridges in `org` (workspace made when missing) and fills them; returns the Bridge ids. */
export async function seed(db: NodePgDatabase<Record<string, unknown>>, o: Seed): Promise<string[]> {
  const nb = o.bridges ?? 2;
  const base = o.base ?? "2026-12-18T12:00:00Z";
  await db.execute(sql`insert into workspaces (id, name) values (${o.org}, ${o.org}) on conflict (id) do nothing`);
  const tag = Math.random().toString(36).slice(2, 7);
  const ids: string[] = [];
  for (let k = 0; k < nb; k++) {
    const r = await db.execute<{ id: string }>(sql`insert into bridges (org_id, name) values (${o.org}, ${`Seed ${tag} ${k + 1}`}) returning id`);
    ids.push(r.rows[0].id);
  }
  const arr = sql`${`{${ids.join(",")}}`}::uuid[]`;
  // ticket i lives on Bridge i % nb with id i; five tickets share each updated_at, and times differ by microseconds
  // inside one millisecond as well as by whole minutes
  await db.execute(sql`
    insert into tickets (org_id, bridge_id, id, state, title, project, priority, runs, attempts, external_ref, cost_usd,
                         source_system, source_type, source_key, grp, release, created_at, updated_at, seen_at)
    select ${o.org}, (${arr})[1 + i % ${nb}], i,
           (array['ready','ready','running','in_review','done','done','done','blocked','held','cancelled','claimed'])[1 + i % 11],
           (array['Fix','Add','Refactor','Speed up','Document','Remove'])[1 + i % 6] || ' ' ||
           (array['login flow','billing page','search index','export job','retry logic','cache layer','audit log','100% coverage','snake_case names'])[1 + (i / 6) % 9] || ' ' || i,
           (array['web','api','mobile'])[1 + i % 3],
           i % 4, i % 3, i % 4,
           case when i % 4 = 0 then 'EXT-' || (i * 3) end,
           case when i % 5 = 0 then round((i % 97) / 10.0, 2) end,
           (array['acme','tracker','sheet'])[1 + i % 3],
           (array['task','bug','story'])[1 + (i / 3) % 3],
           'ABC-' || i,
           case when i % 13 <> 0 then 'STORY-' || lpad((i % ${o.groups})::text, 4, '0') end,
           case when i % 4 <> 0 then 'R' || (i % 12) end,
           ${base}::timestamptz - (i * interval '7 minutes'),
           ${base}::timestamptz - ((i / 5) * interval '1 minute') - ((i / 5) % 997) * interval '1 microsecond',
           ${base}::timestamptz
    from generate_series(1, ${o.tickets}) as i`);
  await db.execute(sql`
    insert into events (org_id, bridge_id, source, id, ts, kind, ticket_id, job_key, body, data)
    select ${o.org}, (${arr})[1 + t % ${nb}], (array['events','ticket_events'])[1 + j % 2], j,
           ${base}::timestamptz - ((j / 3) * interval '11 seconds'),
           (array['state','comment','job.submitted','job.finished','item.claimed','landing.checked','flag'])[1 + j % 7],
           t, 'tickets:' || t || ':r1',
           case when j % 7 = 1 then 'Comment number ' || j end,
           case j % 7
             when 0 then jsonb_build_object('from', 'ready', 'to', 'claimed')
             when 3 then jsonb_build_object('outcome', 'in_review', 'host', 'worker-' || (j % 4))
             when 5 then jsonb_build_object('branch', 'tickets/' || t, 'result', 'clean')
             else '{}'::jsonb end
    from generate_series(1, ${o.events}) as j, lateral (select 1 + (j * 7) % ${o.tickets} as t) x`);
  await db.execute(sql`
    insert into runs (org_id, bridge_id, job_key, run_id, ticket_id, project, runner, route, host, state, started, duration_s, seen_at)
    select ${o.org}, (${arr})[1 + t % ${nb}], 'tickets:' || t || ':r' || (1 + r / ${o.tickets}), 'run-' || r, t,
           (array['web','api','mobile'])[1 + t % 3], 'claude', 'default', 'worker-' || (r % 4),
           (array['completed','completed','failed','running','pending'])[1 + r % 5],
           case when r % 5 <> 4 then ${base}::timestamptz - (r * interval '3 minutes') end,
           case when r % 5 < 3 then 60 + r % 900 end,
           ${base}::timestamptz - (r * interval '3 minutes')
    from generate_series(1, ${o.runs}) as r, lateral (select 1 + r % ${o.tickets} as t) x`);
  return ids;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [url, tickets = "2500", groups = "700", events = "20000", runs = "3000", org = "default"] = process.argv.slice(2);
  if (!url) throw new Error("usage: node scripts/seed-paging.ts <owner database url> [tickets] [groups] [events] [runs] [org]");
  const pg = (await import("pg")).default;
  const { drizzle } = await import("drizzle-orm/node-postgres");
  const pool = new pg.Pool({ connectionString: url, max: 1 });
  try {
    const ids = await seed(drizzle(pool), { tickets: +tickets, groups: +groups, events: +events, runs: +runs, org });
    console.log(`seeded ${tickets} tickets in ${groups} groups, ${events} events, ${runs} runs on Bridges ${ids.join(", ")}`);
  } finally {
    await pool.end();
  }
}
