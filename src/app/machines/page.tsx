import { Suspense } from "react";

import { LiveMachines } from "@/live/machines-live";
import { LiveLoading } from "@/live/screens";

const one = (v: string | string[] | undefined) => (typeof v === "string" && v ? v : undefined);

async function Inner({ searchParams }: { searchParams: PageProps<"/machines">["searchParams"] }) {
  const sp = await searchParams;
  return <LiveMachines tab={one(sp.tab)} range={one(sp.range)} project={one(sp.project)} />;
}

export default function Page({ searchParams }: PageProps<"/machines">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner searchParams={searchParams} />
    </Suspense>
  );
}
