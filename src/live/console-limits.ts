/**
 * Sizes shared by the log route (src/server/run-log.ts) and the console view (src/live/console-view.tsx).
 * No imports: both the server and the browser load this file.
 */
/** Lines in one answer when the reader follows on from an offset. A full answer means more may follow: read again at once. */
export const MAX_LINES = 5000;
/** Lines in the first answer (no offset): the end of the log. */
export const TAIL_LINES = 200;
/** Lines the page draws: the newest. */
export const SHOWN_LINES = 20_000;
/** Lines the page holds in memory for Download; more than this and the oldest are dropped (Download then says "partial"). */
export const HELD_LINES = 100_000;
