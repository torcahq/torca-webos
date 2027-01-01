import { Suspense } from "react";

import { LiveLoading, LiveTickets } from "@/live/screens";

/** One query value as text: the first, when it is repeated. */
const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

async function Inner({ searchParams }: { searchParams: PageProps<"/tickets">["searchParams"] }) {
  const sp = await searchParams;
  const query = { state: one(sp.state), tab: one(sp.tab), view: one(sp.view), ticket: one(sp.ticket), host: one(sp.host), queue: one(sp.queue), page: one(sp.page), size: one(sp.size), source: one(sp.source), source_type: one(sp.source_type), group: one(sp.group), release: one(sp.release), bridge: one(sp.bridge), q: one(sp.q), cursor: one(sp.cursor) };
  return <LiveTickets query={query} project={one(sp.project)} />;
}

export default function Page({ searchParams }: PageProps<"/tickets">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner searchParams={searchParams} />
    </Suspense>
  );
}
