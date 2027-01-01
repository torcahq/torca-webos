import { connection } from "next/server";

import { db } from "@/db/client";
import { health } from "@/server/health";
import pkg from "../../../package.json";

/** GET /healthz — open without login (src/ingest/paths.ts). Never cached. */
export async function GET() {
  await connection(); // answer at request time, never at build time
  const { status, body } = await health(async () => db().$client.query("select 1"), pkg.version);
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}
