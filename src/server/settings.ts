/**
 * Workspace settings: what an admin sets on Settings → General, stored as JSON in
 * `workspaces.settings`. One registry (SETTINGS) gives each setting its limits, default and helper text, so the page,
 * the ingest API and the screens read the same rules. A missing or out-of-range stored value falls back to the
 * default, so an old row or a hand edit never breaks a screen.
 *
 * No Next.js imports: the ingest API (src/ingest/handle.ts) reads the push interval through here too.
 */
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "../db/schema.ts";
import { workspaces } from "../db/schema.ts";
import { INTERVAL_S as DEFAULT_PUSH_S } from "../ingest/protocol.ts";

/** any Drizzle handle on this schema: the app pool, the ingest pool or a transaction */
type Db = NodePgDatabase<typeof schema>;

export type WorkspaceSettings = { pushIntervalS: number };

export type SettingSpec = {
  key: keyof WorkspaceSettings;
  label: string;
  /** whole seconds, inclusive */
  min: number;
  max: number;
  default: number;
  /** quick picks shown next to the field */
  presets: number[];
  /** the helper lines under the field, in order */
  help: string[];
};

export const SETTINGS: SettingSpec[] = [
  {
    key: "pushIntervalS",
    label: "Push interval",
    min: 10,
    max: 3600,
    default: DEFAULT_PUSH_S,
    presets: [30, 60, 300, 900, 1800, 3600],
    help: [
      "How often each Bridge sends its changes (tickets, runs, hosts, events) to this app.",
      "A Bridge picks up a new value at its next push, so a change from a long interval can take up to that long to apply.",
      "Shorter: fresher screens and more database writes. Longer: fewer writes, older screens.",
    ],
  },
];

const clampInt = (v: unknown, spec: SettingSpec) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isInteger(n) && n >= spec.min && n <= spec.max ? n : null;
};

/** Stored JSON → settings; a missing or bad value takes its default. */
export function parseSettings(raw: unknown): WorkspaceSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(SETTINGS.map((s) => [s.key, clampInt(o[s.key], s) ?? s.default])) as WorkspaceSettings;
}

export { duration, pushRules, type PushRules } from "./push-rules.ts";

export async function readSettings(d: Db, orgId: string): Promise<WorkspaceSettings> {
  const [row] = await d.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, orgId)).limit(1);
  return parseSettings(row?.settings);
}

export class SettingsInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SettingsInputError";
  }
}

/**
 * Checks what the form sent (only known keys, whole numbers in range) and stores it. Keys not sent keep their value.
 * The caller has passed the admin gate; `orgId` comes from the session, never from the browser.
 */
export async function saveSettings(d: Db, orgId: string, input: unknown): Promise<WorkspaceSettings> {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new SettingsInputError("Nothing to save.");
  const sent = input as Record<string, unknown>;
  const known = new Map(SETTINGS.map((s) => [s.key as string, s]));
  const unknown = Object.keys(sent).filter((k) => !known.has(k));
  if (unknown.length) throw new SettingsInputError(`Unknown setting: ${unknown[0].slice(0, 40)}.`);
  const [row] = await d.select({ settings: workspaces.settings }).from(workspaces).where(eq(workspaces.id, orgId)).limit(1);
  if (!row) throw new SettingsInputError("This workspace does not exist yet.");
  const changed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sent)) {
    const spec = known.get(k)!;
    const n = clampInt(v, spec);
    if (n === null) throw new SettingsInputError(`${spec.label}: a whole number of seconds from ${spec.min} to ${spec.max}.`);
    changed[k] = n;
  }
  // Merge in the database: keys this form does not know (such as "setupDone") stay, even when set at the same moment.
  const [saved] = await d
    .update(workspaces)
    .set({ settings: sql`${workspaces.settings} || ${JSON.stringify(changed)}::jsonb` })
    .where(eq(workspaces.id, orgId))
    .returning({ settings: workspaces.settings });
  return parseSettings(saved.settings);
}
