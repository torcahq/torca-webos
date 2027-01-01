/** `POST /connect/v1/hello` of torca.cloud/1: token auth, no login (see src/proxy.ts). Logic in src/ingest/. */
import { handle } from "@/ingest/handle";

export const maxDuration = 30;

export function POST(req: Request) {
  return handle("hello", req);
}
