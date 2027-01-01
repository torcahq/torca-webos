/**
 * The Held page's selection and the result of a bulk approval, as plain functions (tests run them with Node).
 *
 * - A selection holds only tickets that were shown to the person, each with the digest it was shown with; it lasts
 *   across pages and filter changes. "Select all shown" adds the rows of this page, never more.
 * - The result of a bulk approval counts every request of it as one action: approved, already ready, skipped (each with
 *   its reason: here before asking, or by the Bridge), and the tickets of requests the Bridge did not do.
 */

export type Picked = { bridgeId: string; id: number; digest: string; title: string };
export type Selection = Record<string, Picked>;
export const keyOf = (t: { bridgeId: string; id: number }) => `${t.bridgeId}/${t.id}`;

/** A row can be selected only with a digest: the text it was shown with. */
export function toggle(sel: Selection, t: { bridgeId: string; id: number; digest: string | null; title: string }, on: boolean): Selection {
  const k = keyOf(t);
  const next = { ...sel };
  if (on && t.digest) next[k] = { bridgeId: t.bridgeId, id: t.id, digest: t.digest, title: t.title };
  else delete next[k];
  return next;
}

/** Select all shown: every row of this page that can be approved; Clear: those rows off again. */
export function selectShown(sel: Selection, rows: { bridgeId: string; id: number; digest: string | null; title: string }[], on: boolean): Selection {
  return rows.reduce((s, r) => toggle(s, r, on), sel);
}

/** The state of the header checkbox: all, some or none of the selectable rows of this page. */
export function shownState(sel: Selection, rows: { bridgeId: string; id: number; digest: string | null }[]): "all" | "some" | "none" {
  const can = rows.filter((r) => r.digest);
  const n = can.filter((r) => sel[keyOf(r)]).length;
  return n === 0 ? "none" : n === can.length ? "all" : "some";
}

/** How many selected tickets are not on this page (hidden by a filter, or on another page). */
export function notShown(sel: Selection, rows: { bridgeId: string; id: number }[]): number {
  const here = new Set(rows.map(keyOf));
  return Object.keys(sel).filter((k) => !here.has(k)).length;
}

/** The button's words: "Approve 12", and "· 3 not on this page" when some are hidden. */
export function approveLabel(sel: Selection, rows: { bridgeId: string; id: number }[]) {
  const n = Object.keys(sel).length;
  const hidden = notShown(sel, rows);
  return { n, hidden, text: `Approve ${n}`, note: hidden ? `${hidden} of them not on this page` : null };
}

/* ---------- the result ---------- */

export type Skip = { bridge_id: string; id: number; reason: string };
export type AskedReq = { id: string; bridge_id: string; tickets: number[] };
export type ReqView = { id: string; state: string; code: string | null; reason: string | null; result: Record<string, unknown> | null };

export type Outcome = {
  /** every request is answered (or was never sent) */
  finished: boolean;
  waiting: number;
  approved: number;
  unchanged: number;
  skipped: Skip[];
  /** requests of it, and how many the Bridge did not do */
  requests: number;
  notDone: number;
};

const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number") : []);

/** What a request the Bridge did not do means for each of its tickets. */
function notDoneReason(v: ReqView): string {
  switch (v.state) {
    case "refused":
      return v.reason || (v.code === "changed" ? "It changed on the Bridge; nothing was approved." : "The Bridge refused it.");
    case "failed":
      return `It failed on the Bridge${v.reason ? `: ${v.reason}` : "."}`;
    case "expired":
      return "The Bridge did not answer in time; nothing was approved.";
    case "unknown":
      return "The Bridge stopped while it ran. Look at the ticket.";
    default:
      return "It was not sent.";
  }
}

export function outcomeOf(asked: AskedReq[], views: ReqView[], before: Skip[]): Outcome {
  const by = new Map(views.map((v) => [v.id, v]));
  const skipped = [...before];
  let approved = 0;
  let unchanged = 0;
  let waiting = 0;
  let notDone = 0;
  for (const a of asked) {
    const v = by.get(a.id);
    if (!v || v.state === "waiting" || v.state === "sent") {
      waiting++;
      continue;
    }
    if (v.state === "undone") continue;
    const res = v.result ?? {};
    // `refused` with code `changed` still lists what was skipped and why
    const listed = new Set<number>();
    if (v.state === "done") {
      approved += ids(res.approved).length;
      unchanged += ids(res.unchanged).length;
      ids(res.approved).forEach((i) => listed.add(i));
      ids(res.unchanged).forEach((i) => listed.add(i));
    } else notDone++;
    for (const s of Array.isArray(res.skipped) ? res.skipped : []) {
      const o = s as { id?: unknown; reason?: unknown };
      if (typeof o.id !== "number") continue;
      listed.add(o.id);
      skipped.push({ bridge_id: a.bridge_id, id: o.id, reason: typeof o.reason === "string" && o.reason ? o.reason : "The Bridge skipped it." });
    }
    if (v.state !== "done") for (const t of a.tickets) if (!listed.has(t)) skipped.push({ bridge_id: a.bridge_id, id: t, reason: notDoneReason(v) });
  }
  return { finished: waiting === 0, waiting, approved, unchanged, skipped, requests: asked.length, notDone };
}

/** One sentence for the toast: what happened, counted as one action. */
export function outcomeLine(o: Outcome, selected: number): string {
  if (!o.finished) return `Waiting for the Bridge… ${selected} ticket${selected === 1 ? "" : "s"} asked${o.requests > 1 ? ` in ${o.requests} requests` : ""}.`;
  const parts = [`${o.approved} of ${selected} approved`];
  if (o.unchanged) parts.push(`${o.unchanged} ready already`);
  if (o.skipped.length) parts.push(`${o.skipped.length} skipped`);
  return `${parts.join(" · ")}.`;
}
