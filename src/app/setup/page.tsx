import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { hasUsers } from "@/auth/first-admin";
import { SetUpForm } from "@/live/sign-in-form";

async function Inner() {
  await connection();
  if (await hasUsers()) redirect("/sign-in");
  return <SetUpForm />;
}

/** The first account; closed for good once there is one. */
export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <Inner />
    </Suspense>
  );
}
