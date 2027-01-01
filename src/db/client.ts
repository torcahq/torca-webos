import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";

import * as schema from "./schema.ts";
import { databaseUrl } from "./url.ts";

export type Db = NodePgDatabase<typeof schema> & { $client: pg.Pool };
const g = globalThis as unknown as { torcaPools?: { app?: Db; ingest?: Db } };

/** One pool per server process and use, kept across hot reloads in development. */
function pool(use: "app" | "ingest", max: number): Db {
  const slots = (g.torcaPools ??= {});
  const have = slots[use];
  if (have) return have;
  const p = new pg.Pool({ connectionString: databaseUrl(), max });
  // a connection that breaks while idle must not end the server; the next query makes a new one
  p.on("error", () => {});
  return (slots[use] = drizzle(p, { schema }));
}

export const db = () => pool("app", 8);

/** The Bridges' pushes have a small pool of their own, so a busy Bridge never takes the screens' connections. */
export const ingestDb = () => pool("ingest", 3);
