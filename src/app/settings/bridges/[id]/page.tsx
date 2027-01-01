import { Suspense } from "react";

import { LiveBridge } from "@/live/bridges";
import { LiveLoading } from "@/live/screens";

async function Inner({ params }: Pick<PageProps<"/settings/bridges/[id]">, "params">) {
  return <LiveBridge id={(await params).id} />;
}

/** The full page of one Bridge. */
export default function Page({ params }: PageProps<"/settings/bridges/[id]">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner params={params} />
    </Suspense>
  );
}
