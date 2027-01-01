import { Suspense } from "react";

import { LiveLoading } from "@/live/screens";
import { LiveNow } from "@/live/now";

const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

async function Inner({ searchParams }: { searchParams: PageProps<"/">["searchParams"] }) {
  const sp = await searchParams;
  return (
    <LiveNow
      project={one(sp.project)}
      view={one(sp.view) === "map" ? "map" : undefined}
      open={one(sp.open)}
      next={{ queue: one(sp.queue), page: one(sp.next_page), waitPage: one(sp.wait_page) }}
      needs={{ page: one(sp.needs_page), size: one(sp.needs_size) }}
    />
  );
}

export default function Page({ searchParams }: PageProps<"/">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner searchParams={searchParams} />
    </Suspense>
  );
}
