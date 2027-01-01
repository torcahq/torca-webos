import { Suspense } from "react";

import { LiveQueues } from "@/live/queues-live";
import { LiveLoading } from "@/live/screens";

const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

async function Inner({ searchParams }: { searchParams: PageProps<"/queues">["searchParams"] }) {
  const sp = await searchParams;
  return <LiveQueues queue={one(sp.queue)} project={one(sp.project)} tag={sp.tag} />;
}

export default function Page({ searchParams }: PageProps<"/queues">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner searchParams={searchParams} />
    </Suspense>
  );
}
