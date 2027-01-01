/** The fixed "now" and the run stages that the UI kit shares. */

export const NOW = "2026-12-17T16:40:00Z";

export const stages = ["queued", "claimed", "preparing", "agent", "verifying", "publishing", "in review", "merged"] as const;
export type Stage = (typeof stages)[number];
