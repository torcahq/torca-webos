"use server";
/** Saves the settings. Checks on the server that an admin is asking, and every value against the registry. */
import { refresh } from "next/cache";

import { whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { RefusedError, requireAdmin } from "@/server/bridges";
import { saveSettings, SettingsInputError, type WorkspaceSettings } from "@/server/settings";

export type SaveResult = { ok: true; value: WorkspaceSettings } | { ok: false; error: string };

export async function saveWorkspaceSettings(input: Record<string, number>): Promise<SaveResult> {
  try {
    const { d, orgId } = await requireAdmin({ who: whoAmI, db });
    const value = await saveSettings(d, orgId, input);
    refresh();
    return { ok: true, value };
  } catch (e) {
    if (e instanceof RefusedError || e instanceof SettingsInputError) return { ok: false, error: e.message };
    console.error("settings: save failed:", e instanceof Error ? e.name : "error");
    return { ok: false, error: "That did not work. Try again." };
  }
}
