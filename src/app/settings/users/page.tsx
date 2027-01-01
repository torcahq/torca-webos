import { Suspense } from "react";

import { LiveLoading } from "@/live/screens";
import { LiveUsers } from "@/live/settings";

export default function Page() {
  return (
    <Suspense fallback={<LiveLoading />}>
      <LiveUsers />
    </Suspense>
  );
}
