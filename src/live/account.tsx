"use client";

/** The signed-in user's account button: `AccountMenu` with this app's pages behind its entries. */
import { useRouter } from "next/navigation";

import { signOut } from "@/app/account-actions";
import { AccountMenu } from "@/ui/account-menu";

export function LiveAccount({ name }: { name: string }) {
  const router = useRouter();
  return <AccountMenu name={name} onAccount={() => router.push("/settings/account")} onSignOut={() => void signOut()} />;
}
