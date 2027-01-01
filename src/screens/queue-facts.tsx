/**
 * The facts of one queue, the same slots in the same order in the side panel and on the queue's page: status, why it
 * needs attention, tags, priority, share, running, the five counts (ready, held, in review, blocked, stuck), earlier names, changes. A value the Bridge did not send is a dash, never 0.
 */
import Link from "next/link";

import { attentionLine, blockedHref, countOrDash, statusWord } from "@/live/queue-limits";
import { NO_TAGS } from "@/live/queue-tags";
import { restoreLeft } from "@/live/queues-map";
import { When, type Cell } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";

export type QueueFactsOf = {
  name: string; priority: string; weight: number; sharePct: number; running: number; maxRunning: number | null; ready: number; held: number;
  paused: boolean; pause?: unknown | null; closedAt?: string | null; deletedAt?: string | null; waiting?: boolean;
  tags: string[]; inReview: number | null; blocked: number | null; stuck: number | null; needsAttention: boolean;
  oldNames: Record<string, string>; changedAt: string | null; changedBy: string | null;
};

/** Status word (the same as the list and the lane), then the reason line with its link while the queue needs attention. */
export function queueFactItems(q: QueueFactsOf, now: Date): Cell[] {
  const why = q.needsAttention ? attentionLine(q) : null;
  return [
    { label: "Status", value: <StatusBadge word={statusWord(q)} />, title: statusWord(q) },
    {
      label: "Attention",
      value: why ? (
        <Link href={blockedHref(q)} className="inline-flex min-h-6 items-center text-person hover:underline pointer-coarse:min-h-11" title={`${why}: see the blocked tickets of queue ${q.name}`}>
          {why}
        </Link>
      ) : undefined,
    },
    { label: "Tags", value: q.tags.length ? q.tags.join(" · ") : NO_TAGS },
    { label: "Priority", value: q.priority },
    { label: "Weight · share", value: `${q.weight} · ${q.sharePct.toFixed(1)} %` },
    { label: "Running / limit", value: `${q.running} / ${q.maxRunning ?? "no limit"}` },
    { label: "Ready", value: String(q.ready) },
    { label: "Held", value: String(q.held) },
    { label: "In review", value: countOrDash(q.inReview) },
    { label: "Blocked", value: countOrDash(q.blocked) },
    { label: "Stuck", value: countOrDash(q.stuck) },
    { label: "Earlier names", value: Object.keys(q.oldNames).length ? Object.keys(q.oldNames).join(", ") : undefined },
    { label: "Changed", value: q.changedAt ? <><When iso={q.changedAt} now={now.toISOString()} />{q.changedBy ? ` by ${q.changedBy}` : ""}</> : undefined },
    ...(q.closedAt ? [{ label: "Closed", value: <When iso={q.closedAt} now={now.toISOString()} /> }] : []),
    ...(q.deletedAt ? [{ label: "Restore", value: restoreLeft(q.deletedAt, now) }] : []),
  ];
}
