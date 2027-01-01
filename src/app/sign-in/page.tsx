import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { access } from "@/auth/access";
import { hasUsers } from "@/auth/first-admin";
import { SignInForm } from "@/live/sign-in-form";

async function Inner() {
  await connection();
  if ((await access()).ok) redirect("/");
  if (!(await hasUsers())) redirect("/setup");
  return <SignInForm />;
}

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-canvas" aria-busy="true" />}>
      <Inner />
    </Suspense>
  );
}
