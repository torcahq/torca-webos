import { Suspense } from "react";

import { LiveLoading } from "@/live/screens";
import { LiveGeneral } from "@/live/settings";

export default function Page() {
  return (
    <Suspense fallback={<LiveLoading />}>
      <LiveGeneral />
    </Suspense>
  );
}
