/** The one status vocabulary (spec §6.2): colour, icon and word always together. */

export type StatusKind = "working" | "good" | "waiting" | "person" | "wrong" | "ended";

const styles: Record<StatusKind, string> = {
  working: "bg-working-bg text-working",
  good: "bg-good-bg text-good",
  waiting: "bg-waiting-bg text-waiting",
  person: "bg-person-bg text-person",
  wrong: "bg-wrong-bg text-wrong",
  ended: "bg-surface text-ended ring-1 ring-inset ring-line",
};

/** Which kind each word of torca's model belongs to. */
export const kindOf: Record<string, StatusKind> = {
  running: "working",
  preparing: "working",
  agent: "working",
  verifying: "working",
  accepted: "good",
  merged: "good",
  queued: "waiting",
  connected: "good",
  online: "good",
  "never seen": "waiting",
  operational: "good",
  available: "good",
  expired: "ended",
  syncing: "working",
  claimed: "working",
  publishing: "working",
  done: "good",
  success: "good",
  live: "good",
  clean: "good",
  ok: "good",
  ready: "waiting",
  retry: "waiting",
  scheduled: "waiting",
  idle: "waiting",
  held: "person",
  "in review": "person",
  paused: "person",
  "needs attention": "person",
  "no new work": "waiting",
  "guarded change": "person",
  blocked: "wrong",
  failed: "wrong",
  offline: "wrong",
  "not logged in": "wrong",
  conflict: "wrong",
  revoked: "ended",
  cancelled: "ended",
  "no changes": "ended",
  declined: "ended",
  unused: "waiting",
  "task failed": "wrong",
  timeout: "wrong",
  "infra failure": "wrong",
  "quota exhausted": "person",
  passed: "good",
  "near limit": "person",
  "next in gate": "working",
  "in gate": "working",
  "waiting for checks": "waiting",
  "no host": "wrong",
  active: "good",
  completed: "good",
  late: "person",
  crashed: "wrong",
  pending: "waiting",
  cancelling: "ended",
  delayed: "person",
  "not run": "ended",
  // the merger (torca docs/merger.md): lanes, pull requests, test runs, causes
  merging: "working",
  landed: "good",
  testing: "working",
  bisecting: "working",
  fixing: "working",
  reverting: "working",
  red: "wrong",
  green: "good",
  flaky: "person",
  culprit: "wrong",
  reverted: "ended",
  closed: "ended",
  "needs you": "person",
  untested: "waiting",
  lost: "ended",
  waiting: "waiting",
  admin: "ended",
  member: "ended",
  open: "wrong",
  "would merge": "waiting",
};

/** The colour of a status, for marks in charts and the map (always next to a word or a legend). */
export const toneOf = (word: string) => {
  const k = kindOf[word] ?? "waiting";
  return { fg: `var(--color-${k === "ended" ? "ended" : k})`, bg: k === "ended" ? "var(--color-sunken)" : `var(--color-${k}-bg)` };
};

function Icon({ kind }: { kind: StatusKind }) {
  const common = { width: 12, height: 12, viewBox: "0 0 12 12", "aria-hidden": true } as const;
  switch (kind) {
    case "working":
      return (
        <svg {...common}>
          <circle cx="6" cy="6" r="3" fill="currentColor" className="origin-center animate-pulse" />
        </svg>
      );
    case "good":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M2.5 6.2 5 8.6l4.5-5" />
        </svg>
      );
    case "waiting":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="6" cy="6" r="4.3" />
          <path d="M6 3.6V6l1.7 1.1" />
        </svg>
      );
    case "person":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
          <path d="M3.4 6.3V3.4a.8.8 0 0 1 1.6 0V6M5 5.6V2.6a.8.8 0 0 1 1.6 0v3M6.6 5.6V3.2a.8.8 0 0 1 1.6 0v3.6c0 2-1.2 3.4-3 3.4-1.4 0-2.1-.8-2.8-2L2.1 6.7a.8.8 0 0 1 1.3-.9l.6.8" />
        </svg>
      );
    case "wrong":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="m3 3 6 6M9 3 3 9" />
        </svg>
      );
    case "ended":
      return (
        <svg {...common} fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M3 6h6" />
        </svg>
      );
  }
}

/** A fixed-width plate, so badges form one aligned column down every list. */
export function StatusBadge({ word, kind }: { word: string; kind?: StatusKind }) {
  const k = kind ?? kindOf[word] ?? "waiting";
  return (
    <span
      className={`inline-flex h-6 w-[8rem] shrink-0 items-center rounded-full font-medium ${word.length > 12 ? "gap-1 px-2 text-[12px]" : "gap-1.5 px-2.5 text-[12.5px]"} ${styles[k]}`}
    >
      <Icon kind={k} />
      <span className="truncate">{word}</span>
    </span>
  );
}
