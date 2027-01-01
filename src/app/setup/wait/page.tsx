import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { access } from "@/auth/access";
import { setupGate } from "@/auth/setup-gate";
import { currentWorkspaceId } from "@/auth/workspace";
import { db } from "@/db/client";
import { plainBtn, primaryBtn, SetupFrame } from "@/live/setup-frame";
import { WaitScreen } from "@/live/wait-screen";
import { afterDone, bridgeProgress, isSetupDone } from "@/server/setup";

async function Inner({ searchParams }: { searchParams: PageProps<"/setup/wait">["searchParams"] }) {
  await connection();
  const who = await access();
  const gate = setupGate(who);
  if (gate === "sign-in") redirect("/sign-in");
  if (gate === "refuse") {
    return (
      <SetupFrame step={4} title="Only an admin can open this page">
        <Link href="/" className={primaryBtn}>Go to torca webOS</Link>
      </SetupFrame>
    );
  }
  const orgId = await currentWorkspaceId();
  const to = afterDone("wait", await isSetupDone(db(), orgId));
  if (to) redirect(to);
  const sp = await searchParams;
  const id = typeof sp.bridge === "string" ? sp.bridge : "";
  if (!(await bridgeProgress(db(), orgId, id))) {
    return (
      <SetupFrame step={4} title="Which Bridge?">
        <p className="text-[13.5px] text-ink-2">This address names no Bridge. Go back and connect one.</p>
        <div className="mt-4">
          <Link href="/setup/connect" className={plainBtn}>Back</Link>
        </div>
      </SetupFrame>
    );
  }
  return (
    <SetupFrame step={4} title="Waiting for the first data">
      <WaitScreen bridgeId={id} />
    </SetupFrame>
  );
}

/** Setup step 4: waits for the Bridge's first data. Admin only. */
export default function Page({ searchParams }: PageProps<"/setup/wait">) {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <Inner searchParams={searchParams} />
    </Suspense>
  );
}
