import { Suspense } from "react";

import { LiveLoading } from "@/live/screens";
import { LiveOwnAccount } from "@/live/settings";

async function Inner({ searchParams }: PageProps<"/settings/account">) {
  return <LiveOwnAccount changed={(await searchParams).changed === "1"} />;
}

export default function Page(props: PageProps<"/settings/account">) {
  return (
    <Suspense fallback={<LiveLoading />}>
      <Inner {...props} />
    </Suspense>
  );
}
