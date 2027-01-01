import { Suspense } from "react";

import { LiveLoading } from "@/live/screens";
import { LiveTicket } from "@/live/work-more";

async function Inner({ params, searchParams }: Pick<PageProps<"/tickets/[id]">, "params" | "searchParams">) {
  const [{ id }, { project, runs, history, console: consoleRun }] = await Promise.all([params, searchParams]);
  const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);
  return <LiveTicket id={id} project={one(project)} runsCursor={one(runs)} historyCursor={one(history)} consoleRun={one(consoleRun)} />;
}

export default function Page({ params, searchParams }: PageProps<"/tickets/[id]">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner params={params} searchParams={searchParams} />
    </Suspense>
  );
}
