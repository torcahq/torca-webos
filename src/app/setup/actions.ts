"use server";
/** The setup screens' actions: the state of a Bridge, and "setup is done". Admin only, checked on the server. */
import { whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { RefusedError } from "@/server/bridges";
import { setupActions } from "@/server/setup";
import type { BridgeProgress } from "@/live/wait-step";

const actions = setupActions({ who: whoAmI, db });

export type CheckResult = { ok: true; value: BridgeProgress | null } | { ok: false };

export async function checkBridge(bridgeId: string): Promise<CheckResult> {
  try {
    return { ok: true, value: await actions.check(bridgeId) };
  } catch (e) {
    if (!(e instanceof RefusedError)) console.error("setup: check failed:", e instanceof Error ? e.name : "error");
    return { ok: false };
  }
}

export async function finishSetup(): Promise<{ ok: boolean }> {
  try {
    await actions.finish();
    return { ok: true };
  } catch (e) {
    if (!(e instanceof RefusedError)) console.error("setup: finish failed:", e instanceof Error ? e.name : "error");
    return { ok: false };
  }
}
