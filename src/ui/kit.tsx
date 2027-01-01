import type { CSSProperties, ReactNode } from "react";
import { NOW, stages, type Stage } from "./stages";
import { whenText } from "@/live/format";
import { StatusBadge } from "./status";
import { phaseTone } from "./phases";

/* ---------- Text and time ---------- */

/** Relative time within 7 days, else a date; full date, time and zone on hover. */
export function When({ iso, now = NOW }: { iso?: string; now?: string }) {
  if (!iso) return <span className="text-ink-3">—</span>;
  const full = new Date(iso).toUTCString().replace("GMT", "UTC");
  const text = whenText(iso, now);
  return (
    <time dateTime={iso} title={full} className="num">
      {text}
    </time>
  );
}

/** Machine values (IDs, SHAs, branches, commands) in mono; nothing else is. */
export function Mono({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`font-mono text-[12.5px] ${className}`}>{children}</span>;
}

export const usd = (n?: number) => (n === undefined ? undefined : `$${n.toFixed(2)}`);
export const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)} M` : n >= 1000 ? `${(n / 1000).toFixed(1)} k` : `${n}`);

/* ---------- Controls ---------- */

export function Button({
  children,
  tone = "plain",
  size = "md",
  disabled,
  why,
}: {
  children: ReactNode;
  tone?: "plain" | "main" | "danger" | "quiet";
  size?: "sm" | "md";
  /** off, with the reason on hover (e.g. the Bridge is offline) */
  disabled?: boolean;
  why?: string;
}) {
  const tones = {
    plain: "bg-surface text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken",
    main: "bg-ink text-white hover:bg-[#22324a]",
    danger: "bg-surface text-wrong shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-wrong-bg",
    quiet: "text-ink-2 hover:bg-sunken hover:text-ink",
  };
  const sizes = { sm: "min-h-7 px-2.5 text-[13px]", md: "min-h-8 px-3 text-[13.5px]" };
  return (
    <button
      type="button"
      disabled={disabled}
      title={why}
      className={`inline-flex shrink-0 items-center justify-start gap-1.5 rounded-[7px] font-medium whitespace-nowrap ${sizes[size]} ${
        disabled ? "cursor-not-allowed bg-sunken text-ink-3 shadow-[inset_0_0_0_1px_var(--color-line)]" : tones[tone]
      }`}
    >
      {children}
    </button>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded-[4px] bg-sunken px-1.5 py-px font-mono text-[11px] text-ink-3 shadow-[inset_0_0_0_1px_var(--color-line)]">
      {children}
    </kbd>
  );
}

/** Segmented filter. The current choice is the only violet thing in it. */
export function Tabs({ items, current }: { items: { label: string; n?: number }[]; current: string }) {
  return (
    <div className="flex flex-wrap gap-1 rounded-[9px] bg-surface p-1 shadow-[inset_0_0_0_1px_var(--color-line)]">
      {items.map((t) => (
        <button
          type="button"
          key={t.label}
          aria-pressed={t.label === current}
          className={`inline-flex min-h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[13px] ${
            t.label === current ? "bg-accent-bg font-semibold text-accent" : "text-ink-2 hover:text-ink"
          }`}
        >
          {t.label}
          {t.n !== undefined && <span className="num text-ink-3">{t.n}</span>}
        </button>
      ))}
    </div>
  );
}

export function Avatar({ name }: { name: string }) {
  return (
    <span
      title={name}
      className="inline-grid size-6 shrink-0 place-items-center rounded-full bg-slate-c text-[11px] font-semibold text-slate-a"
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/* ---------- Containers (one border per level) ---------- */

export function Card({
  title,
  count,
  meta,
  actions,
  children,
  flush = false,
  className = "",
  foot,
  id,
}: {
  /** an address in the page (`#id`) */
  id?: string;
  title?: string;
  count?: number | string;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  /** the card's last slot, full width: the paging control of a long list */
  foot?: ReactNode;
  flush?: boolean;
  className?: string;
}) {
  return (
    <section id={id} className={`@container min-w-0 scroll-mt-4 rounded-[12px] bg-surface shadow-card ring-1 ring-line ${className}`}>
      {title && (
        // narrow: the note goes on its own line, so that the title keeps one
        <header className="flex min-h-12 flex-wrap content-center items-center gap-x-2 gap-y-0.5 px-4 py-1 @[560px]:flex-nowrap @[560px]:pb-0">
          <h2 className="text-[14px] font-semibold @[560px]:shrink-0">{title}</h2>
          {count !== undefined && <span className="num text-[13px] text-ink-3">{count}</span>}
          {meta && <span className="order-last min-w-0 basis-full truncate text-[12.5px] text-ink-3 @[560px]:order-none @[560px]:basis-auto">{meta}</span>}
          <div className="ml-auto flex items-center gap-2">{actions}</div>
        </header>
      )}
      <div className={flush ? "" : "px-4 pb-4"}>{children}</div>
      {foot}
    </section>
  );
}

/* ---------- Numbers ---------- */

/** Stat tile: value · label · note, then a trend. Same slots and height on every tile. */
export function Kpi({
  value,
  unit,
  label,
  note,
  trend,
  meter,
}: {
  value: string;
  unit?: string;
  label: string;
  note: string;
  trend?: number[];
  meter?: { value: number; max: number };
}) {
  return (
    <div className="flex min-w-0 flex-col rounded-[12px] bg-surface px-4 pt-3 pb-3 shadow-card ring-1 ring-line">
      <span className="text-[12.5px] font-medium text-ink-2">{label}</span>
      <span className="mt-1 flex items-baseline gap-1">
        <span className="num text-[26px] leading-none font-semibold tracking-tight">{value}</span>
        {unit && <span className="num text-[13px] text-ink-3">{unit}</span>}
      </span>
      <span className="mt-1 truncate text-[12px] text-ink-3" title={note}>
        {note}
      </span>
      <div className="mt-2 h-7">
        {trend && <Spark data={trend} w={220} h={28} fill />}
        {meter && (
          <div className="pt-3">
            <Meter value={meter.value} max={meter.max} />
          </div>
        )}
      </div>
    </div>
  );
}

/** A thin bar for a share of a whole. Ink fill; the number sits next to it, never inside. */
export function Meter({ value, max, warnAt, label }: { value: number; max: number; warnAt?: number; label?: string }) {
  const pct = max === 0 ? 0 : Math.min(100, (value / max) * 100);
  const warn = warnAt !== undefined && pct >= warnAt;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-rule" role="meter" aria-label={label} aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className={`h-full rounded-full ${warn ? "bg-person" : "bg-chart-1"}`} style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Sparkline: one series, 2 px line, last point marked. Hover shows first, last, min and max. */
export function Spark({
  data,
  w = 120,
  h = 28,
  fill = false,
  tone = "var(--color-accent)",
  max: maxIn,
}: {
  data: number[];
  w?: number;
  h?: number;
  fill?: boolean;
  tone?: string;
  max?: number;
}) {
  const max = maxIn ?? Math.max(...data, 1);
  const step = w / Math.max(1, data.length - 1);
  const y = (v: number) => h - 3 - (v / max) * (h - 6);
  const pts = data.map((v, i) => `${(i * step).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const last = data[data.length - 1];
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="block h-full w-full overflow-visible" role="img">
      <title>{`from ${data[0]} to ${last}; low ${Math.min(...data)}, high ${Math.max(...data)}`}</title>
      {fill && <polygon points={`0,${h} ${pts} ${w},${h}`} fill={tone} opacity="0.08" />}
      <polyline points={pts} fill="none" stroke={tone} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <circle cx={w} cy={y(last)} r="2.4" fill={tone} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Vertical bars, one series, with an axis of a few labels and a hover value per bar. */
export function Bars({
  data,
  labels,
  h = 140,
  format = (v: number) => `${v}`,
  tone = "var(--color-accent)",
  highlightLast = true,
  under,
}: {
  data: number[];
  labels: string[];
  h?: number;
  format?: (v: number) => string;
  tone?: string;
  highlightLast?: boolean;
  /** A second, overlapping share of each bar (e.g. failed runs), drawn from the base. */
  under?: { data: number[]; tone: string; label: string };
}) {
  const max = Math.max(...data) * 1.1;
  const ticks = [0, max / 2, max].map((v) => Math.round(v));
  return (
    <div className="grid grid-cols-[2.5rem_minmax(0,1fr)] gap-x-2">
      <div className="relative" style={{ height: h }}>
        {ticks.map((t, i) => (
          <span key={i} className="num absolute right-0 -translate-y-1/2 text-[11px] text-ink-3" style={{ top: h - (t / max) * h }}>
            {format(t)}
          </span>
        ))}
      </div>
      <div className="relative flex items-end gap-[2px]" style={{ height: h }}>
        {ticks.map((t, i) => (
          <span key={i} className="absolute inset-x-0 border-t border-rule" style={{ top: h - (t / max) * h }} />
        ))}
        {data.map((v, i) => (
          <div key={i} className="group relative flex h-full min-w-0 flex-1 items-end" title={`${labels[i]}: ${format(v)}${under ? `, ${under.label} ${under.data[i]}` : ""}`}>
            <div
              className="relative w-full rounded-t-[3px]"
              style={{ height: `${(v / max) * 100}%`, background: tone, opacity: highlightLast && i !== data.length - 1 ? 0.55 : 1 }}
            >
              {under && under.data[i] > 0 && (
                <div className="absolute inset-x-0 bottom-0 rounded-t-[2px] border-t-2 border-surface" style={{ height: `${(under.data[i] / v) * 100}%`, background: under.tone }} />
              )}
            </div>
            <span className="pointer-events-none absolute -top-5 left-1/2 hidden -translate-x-1/2 rounded bg-ink px-1.5 py-0.5 text-[11px] whitespace-nowrap text-white group-hover:block">
              {format(v)}
            </span>
          </div>
        ))}
      </div>
      <span />
      <div className="mt-1 flex justify-between text-[11px] text-ink-3">
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
    </div>
  );
}

/* ---------- Stage track: where a run or ticket is in the flow ---------- */

const runStages: Stage[] = ["claimed", "preparing", "agent", "verifying", "publishing"];

/** Five pips, one per phase of a run (colours: ./phases.tsx): done ones filled, the current one an outline that fills again and again, later ones an empty outline. */
export function StageTrack({ stage, failed = false }: { stage: Stage; failed?: boolean }) {
  const at = runStages.indexOf(stage);
  return (
    <span className="inline-flex items-center gap-1" title={`stage: ${stage}`}>
      {runStages.map((s, i) => (
        <span
          key={s}
          className={`h-2 w-4 overflow-hidden rounded-full border ${i > at ? "border-line" : i === at && failed ? "border-wrong bg-wrong" : ""}`}
          style={i < at || (i === at && !failed) ? { borderColor: phaseTone(s)?.solid, background: i < at ? phaseTone(s)?.solid : undefined } : undefined}
        >
          {i === at && !failed && <span className="phase-fill block h-full" style={{ background: phaseTone(s)?.solid }} />}
        </span>
      ))}
      <span className="ml-1 text-[12px] text-ink-2">{stage}</span>
    </span>
  );
}
export { stages };

/* ---------- Lists: one row layout, wide or stacked by its own container ---------- */

export type Cell = { label: string; value: ReactNode; title?: string };

/**
 * Status | name and context | fixed cells | actions at the right end.
 * Wide from 760 px of its container; below that the same slots stack in the same order.
 */
/**
 * Container width from which a list shows as a table (below it, each row stacks its slots). "md" suits a few
 * columns; "lg" is for lists whose fixed columns leave too little room for the name below about 1,040 px.
 * Full class strings, so Tailwind sees them.
 */
const WIDE = {
  md: { row: "@[760px]:grid-cols-(--cols) @[760px]:items-center", cell: "@[760px]:block", label: "@[760px]:hidden", act: "@[760px]:pt-0", head: "@[760px]:grid @[760px]:grid-cols-(--cols)" },
  lg: { row: "@[1040px]:grid-cols-(--cols) @[1040px]:items-center", cell: "@[1040px]:block", label: "@[1040px]:hidden", act: "@[1040px]:pt-0", head: "@[1040px]:grid @[1040px]:grid-cols-(--cols)" },
  // seven or more fixed columns with a slim actions slot (the ticket list)
  xl: { row: "@[1120px]:grid-cols-(--cols) @[1120px]:items-center", cell: "@[1120px]:block", label: "@[1120px]:hidden", act: "@[1120px]:pt-0", head: "@[1120px]:grid @[1120px]:grid-cols-(--cols)" },
  // nine fixed columns, one of them a long phrase (the Hosts list)
  "2xl": { row: "@[1240px]:grid-cols-(--cols) @[1240px]:items-center", cell: "@[1240px]:block", label: "@[1240px]:hidden", act: "@[1240px]:pt-0", head: "@[1240px]:grid @[1240px]:grid-cols-(--cols)" },
} as const;
export type ListWidth = keyof typeof WIDE;
const NAME_WIDTH = "minmax(0,2fr)";
const colsOf = (status: boolean | string | undefined, name: string, columns: string, actions: string | false) => `${status ? "8rem " : ""}${name} ${columns}${actions === false ? "" : ` ${actions}`}`;

export function ListRow({
  status,
  name,
  context,
  cells,
  actions,
  columns,
  lead,
  wide = "md",
  actionsWidth = "9.5rem",
  nameWidth = NAME_WIDTH,
}: {
  status?: string;
  name: ReactNode;
  context?: ReactNode;
  cells: Cell[];
  actions?: ReactNode;
  columns: string;
  lead?: ReactNode;
  wide?: ListWidth;
  /** width of the actions slot; the same in ListHead. `false`: the list has no actions, so no slot (and no empty column) */
  actionsWidth?: string | false;
  /** the name column's track; the same in ListHead */
  nameWidth?: string;
}) {
  const w = WIDE[wide];
  const style = { "--cols": colsOf(status, nameWidth, columns, actionsWidth) } as CSSProperties;
  return (
    <div style={style} className={`grid gap-x-4 gap-y-1 px-4 py-2.5 hover:bg-sunken ${w.row}`}>
      {status && (
        <div>
          <StatusBadge word={status} />
        </div>
      )}
      <div className="flex min-w-0 items-center gap-2.5">
        {lead}
        <div className="min-w-0">
          <div className="truncate font-medium" title={typeof name === "string" ? name : undefined}>
            {name}
          </div>
          {context && <div className="truncate text-[12.5px] text-ink-3">{context}</div>}
        </div>
      </div>
      {cells.map((c) => (
        <div key={c.label} className={`grid min-w-0 grid-cols-[7.5rem_minmax(0,1fr)] items-center text-[13px] ${w.cell}`}>
          <span className={`text-ink-3 ${w.label}`}>{c.label}</span>
          <span className="num block min-w-0 truncate" title={c.title ?? (typeof c.value === "string" ? c.value : undefined)}>
            {c.value ?? <span className="text-ink-3">—</span>}
          </span>
        </div>
      ))}
      {actionsWidth !== false && <div className={`flex justify-end gap-1.5 pt-1 ${w.act}`}>{actions}</div>}
    </div>
  );
}

export function ListHead({ labels, columns, status = true, wide = "md", actionsWidth = "9.5rem", nameWidth = NAME_WIDTH }: { labels: string[]; columns: string; status?: boolean; wide?: ListWidth; actionsWidth?: string | false; nameWidth?: string }) {
  const style = { "--cols": colsOf(status, nameWidth, columns, actionsWidth) } as CSSProperties;
  return (
    <div style={style} className={`hidden gap-x-4 border-y border-rule bg-sunken px-4 py-2 text-[12px] font-medium text-ink-3 ${WIDE[wide].head}`}>
      {status && <span>Status</span>}
      <span>Name</span>
      {labels.map((l) => (
        <span key={l}>{l}</span>
      ))}
      {actionsWidth !== false && <span className="text-right">Actions</span>}
    </div>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-rule">{children}</div>;
}

/** Label and value pairs in a fixed two-column grid; empty values keep their slot. */
export function Facts({ items }: { items: Cell[] }) {
  return (
    <dl className="divide-y divide-rule">
      {items.map((f) => (
        <div key={f.label} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 py-2 text-[13px]">
          <dt className="text-ink-3">{f.label}</dt>
          <dd className="num min-w-0 truncate" title={f.title ?? (typeof f.value === "string" ? f.value : undefined)}>
            {f.value ?? <span className="text-ink-3">—</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function Empty({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[9px] bg-sunken px-4 py-4">
      <div className="min-w-0">
        <p className="font-medium">{title}</p>
        <p className="text-[13px] text-ink-2">{children}</p>
      </div>
      <div className="ml-auto">{action}</div>
    </div>
  );
}

/** Legend item: a swatch plus a word, so colour is never the only signal. */
export function Key({ color, label, dashed }: { color: string; label: string; dashed?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-2">
      <span className="inline-block h-2.5 w-3.5 rounded-[2px]" style={dashed ? { border: `1.5px dashed ${color}` } : { background: color }} />
      {label}
    </span>
  );
}
