import { Suspense } from "react";

import { LiveQueue } from "@/live/queues-live";
import { LiveLoading } from "@/live/screens";

const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

async function Inner({ params, searchParams }: PageProps<"/queues/[name]">) {
  const [{ name }, sp] = await Promise.all([params, searchParams]);
  return <LiveQueue name={decodeURIComponent(name).slice(0, 200)} q={{ tab: one(sp.tab), state: one(sp.state), page: one(sp.page), size: one(sp.size), held: one(sp.held_page), heldSize: one(sp.held_size), history: one(sp.history_page), historySize: one(sp.history_size) }} />;
}

export default function Page(props: PageProps<"/queues/[name]">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner {...props} />
    </Suspense>
  );
}
