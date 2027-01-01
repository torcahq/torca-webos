import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { access } from "@/auth/access";
import { appUrl, serverPort } from "@/auth/address";
import { setupGate } from "@/auth/setup-gate";
import { currentWorkspaceId } from "@/auth/workspace";
import { db } from "@/db/client";
import { afterDone, isSetupDone } from "@/server/setup";
import { plainBtn, primaryBtn, SetupFrame } from "@/live/setup-frame";
import { WebAddressFacts } from "@/live/web-address-facts";

async function Inner() {
  await connection();
  const who = await access();
  const gate = setupGate(who);
  if (gate === "sign-in") redirect("/sign-in");
  if (gate === "refuse") {
    return (
      <SetupFrame step={2} title="Only an admin can open this page">
        <Link href="/" className={primaryBtn}>Go to torca webOS</Link>
      </SetupFrame>
    );
  }
  const to = afterDone("address", await isSetupDone(db(), await currentWorkspaceId()));
  if (to) redirect(to);
  return (
    <SetupFrame step={2} title="Where will people open torca webOS?">
      <WebAddressFacts configured={appUrl()} port={serverPort()} />
      <p className="mt-4 text-[12.5px] text-ink-small">Nothing is saved on this screen.</p>
      <div className="mt-3 flex gap-2">
        <Link href="/setup/connect" className={primaryBtn}>Continue</Link>
        <Link href="/setup/connect" className={plainBtn}>Skip</Link>
      </div>
    </SetupFrame>
  );
}

/** Setup step 2: explains the web address. Admin only. */
export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <Inner />
    </Suspense>
  );
}
