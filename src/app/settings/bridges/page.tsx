import { Suspense } from "react";

import { LiveBridges } from "@/live/bridges";
import { LiveLoading } from "@/live/screens";

export default function Page() {
  return (
    <Suspense fallback={<LiveLoading />}>
      <LiveBridges />
    </Suspense>
  );
}
