import { Suspense } from "react";

import { LiveNewQueue } from "@/live/queues-live";
import { LiveLoading } from "@/live/screens";

/** `new` is a reserved queue name in torca, so this address never hides a queue. */
export default function Page() {
  return (
    <Suspense fallback={<LiveLoading />}>
      <LiveNewQueue />
    </Suspense>
  );
}
