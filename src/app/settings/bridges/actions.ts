"use server";
/**
 * Bridge changes. Every action checks on the server that an admin is asking, never trusting what the browser sends. The rules
 * live in src/server/bridges.ts so tests can run them.
 *
 * A token action returns the clear token in its own response, once: Server Action responses are POST answers that
 * nothing caches, the token is never logged, never put in a URL, and the page itself only ever shows its prefix.
 */
import { refresh } from "next/cache";

import { whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { bridgeActions, InputError, RefusedError, type ShownToken } from "@/server/bridges";

const actions = bridgeActions({ who: whoAmI, db });

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

/** Turns the known refusals into a message for the page; anything else is logged without its arguments. */
async function run<T>(what: string, f: () => Promise<T>): Promise<Result<T>> {
  try {
    const value = await f();
    refresh();
    return { ok: true, value };
  } catch (e) {
    if (e instanceof RefusedError || e instanceof InputError) return { ok: false, error: e.message };
    console.error(`bridges: ${what} failed:`, e instanceof Error ? e.name : "error");
    return { ok: false, error: "That did not work. Try again." };
  }
}

export async function addBridge(name: string): Promise<Result<{ id: string; name: string }>> {
  return run("add", () => actions.addBridge(name));
}

export async function createBridgeToken(bridgeId: string): Promise<Result<ShownToken>> {
  return run("create token", () => actions.createToken(bridgeId));
}

export async function replaceBridgeToken(bridgeId: string): Promise<Result<ShownToken>> {
  return run("replace token", () => actions.replaceToken(bridgeId));
}

export async function revokeBridge(bridgeId: string): Promise<Result<{ revoked: number }>> {
  return run("revoke", () => actions.revoke(bridgeId));
}

export async function renameBridge(bridgeId: string, name: string): Promise<Result<{ id: string; name: string }>> {
  return run("rename", () => actions.rename(bridgeId, name));
}

export async function deleteBridge(bridgeId: string, typedName?: string): Promise<Result<{ deleted: string }>> {
  return run("delete", () => actions.remove(bridgeId, typedName));
}
