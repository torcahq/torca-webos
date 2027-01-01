import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { access } from "@/auth/access";
import { setupGate } from "@/auth/setup-gate";
import { currentWorkspaceId } from "@/auth/workspace";
import { db } from "@/db/client";
import { ConnectForm } from "@/live/connect-form";
import { primaryBtn, SetupFrame } from "@/live/setup-frame";
import { listBridges } from "@/server/bridges";
import { afterDone, isSetupDone } from "@/server/setup";

async function Inner() {
  await connection();
  const who = await access();
  const gate = setupGate(who);
  if (gate === "sign-in") redirect("/sign-in");
  if (gate === "refuse") {
    return (
      <SetupFrame step={3} title="Only an admin can open this page">
        <Link href="/" className={primaryBtn}>Go to torca webOS</Link>
      </SetupFrame>
    );
  }
  const orgId = await currentWorkspaceId();
  const to = afterDone("connect", await isSetupDone(db(), orgId));
  if (to) redirect(to);
  const rows = await listBridges(db(), orgId);
  const first = rows[0];
  return (
    <SetupFrame step={3} title="Connect torca">
      <ConnectForm bridge={first ? { id: first.id, name: first.name, hasToken: first.liveTokens > 0 } : null} />
    </SetupFrame>
  );
}

/** Setup step 3: add a Bridge and make its token. Admin only. */
export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <Inner />
    </Suspense>
  );
}
