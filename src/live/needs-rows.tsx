/**
 * One compact row per ticket that needs a person, the same five slots in the same order on every row:
 * status · #key · title (one line, the full text on hover) · project · updated. Wide: one line in a grid. Narrow: the
 * same slots stacked (status and key, title, project and updated). Every row has the same height, and a short last
 * page is filled with blank space, so the box does not change height between pages. A click anywhere on a row opens
 * the ticket in the side panel (a PeekLink stretched over the row). Light theme, 24 px targets (44 px on phone).
 */
import type { CSSProperties } from "react";

import { TicketHead, TicketRow, type TicketSlot } from "@/ui/rows";

export type NeedsTicket = { bridgeId: string; id: number; state: string; title: string; project: string; updatedAt: Date | string };

/** Row heights: wide is one line, narrow is two. Kept here so the filler uses the same numbers. */
const ROW_NARROW = "4.5rem";
const ROW_WIDE = "2.75rem";
/** A blocked or held ticket has no machine, run time, cost or queue to show here: the same for every row of this list. */
const HIDE: TicketSlot[] = ["queue", "machine", "runTime", "cost", "reason"];

export function NeedsRows({ rows, size }: { rows: NeedsTicket[]; now?: Date; size: number }) {
  const missing = Math.max(0, size - rows.length);
  return (
    <div className="@container">
      <TicketHead hide={HIDE} />
      <ul>
        {rows.map((t) => (
          <li key={`${t.bridgeId}:${t.id}`} className="not-first:border-t not-first:border-rule">
            <TicketRow t={{ id: t.id, title: t.title, repository: t.project, state: t.state }} hide={HIDE} fixed={{ narrow: ROW_NARROW, wide: ROW_WIDE }} />
          </li>
        ))}
        {missing > 0 && (
          <li
            aria-hidden="true"
            style={{ "--n": missing, "--h-narrow": ROW_NARROW, "--h-wide": ROW_WIDE } as CSSProperties}
            className="h-[calc(var(--n)*var(--h-narrow))] @[560px]:h-[calc(var(--n)*var(--h-wide))]"
          />
        )}
      </ul>
    </div>
  );
}
