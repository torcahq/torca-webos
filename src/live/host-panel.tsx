/**
 * What the side panel (and the stories) show of one worker besides its runs: its load at the last report and its
 * settings, read-only. Settings say where each value comes from: `host.toml` when the worker's `from_file` names it,
 * else the default. A value the worker did not report keeps its slot and shows "—". Every string here came from a
 * worker: it is shown as plain text (React escapes it), already cleaned and cut by ./host-load.ts.
 */
import type { ReactNode } from "react";

import type { HostSettingsT, HostT } from "@/api-schema/v1";
import { Facts, Meter } from "@/ui/kit";

import { originOf, slotsHelp, slotsLine, type SettingName } from "./host-load";

const SECTION = "mt-4";
const H3 = "mb-1.5 text-[12.5px] font-medium text-ink-3";

export const pct = (v: number | null) => (v === null ? undefined : `${Math.round(v)} %`);
export const gb = (v: number | null) => (v === null ? undefined : `${Number.isInteger(v) ? v : v.toFixed(1)} GB`);
/** "37.8 of 64 GB free" when both are known, else whichever is. */
export function memoryText(free: number | null, total: number | null) {
  if (free !== null && total !== null) return `${gb(free)} free of ${gb(total)}`;
  return free !== null ? `${gb(free)} free` : total !== null ? `${gb(total)} in all` : undefined;
}

/** "3 running · 4 allowed now of 16": the maximum is "—" when the worker does not report it. */
export const slotsText = (h: Pick<HostT, "slots_used" | "slots_limit" | "slots_max">) => slotsLine(h.slots_used, h.slots_limit, h.slots_max);

export function HostLoadSection({ h }: { h: HostT }) {
  return (
    <section className={SECTION}>
      <h3 className={H3}>{h.stale ? "Load at its last report (the worker is offline)" : "Load at its last report"}</h3>
      <Facts
        items={[
          { label: "CPU", value: h.cpu_pct === null ? undefined : <span className="flex items-center gap-2"><span>{pct(h.cpu_pct)}</span><span className="w-16"><Meter value={h.cpu_pct} max={100} label="CPU use" warnAt={h.settings?.busy_above_pct ?? undefined} /></span></span>, title: pct(h.cpu_pct) },
          { label: "Memory used", value: h.mem_pct === null ? undefined : <span className="flex items-center gap-2"><span>{pct(h.mem_pct)}</span><span className="w-16"><Meter value={h.mem_pct} max={100} label="Memory use" warnAt={h.settings?.busy_above_pct ?? undefined} /></span></span>, title: pct(h.mem_pct) },
          { label: "Memory", value: memoryText(h.memory_free_gb, h.memory_total_gb) },
          { label: "Busy", value: h.busy === null ? undefined : h.busy ? `yes: ${h.busy_reason ?? "no reason reported"}` : "no" },
          { label: "Slots", value: slotsText(h), title: slotsHelp(h.settings?.slots_mode) },
        ]}
      />
      <p className="mt-1 text-[12px] text-ink-3">{slotsHelp(h.settings?.slots_mode)}</p>
    </section>
  );
}

type Row = { name: SettingName; label: string; value: ReactNode };

function settingRows(s: HostSettingsT): Row[] {
  const list = (items: string[]) =>
    items.length ? (
      <ul className="grid gap-0.5">
        {items.map((x, i) => (
          <li key={i} className="break-all">{x}</li>
        ))}
      </ul>
    ) : undefined;
  return [
    { name: "limit", label: "Slots, at most", value: `${s.limit}` },
    { name: "slots_mode", label: "Slots mode", value: s.slots_mode ?? undefined },
    { name: "busy_above_pct", label: "Busy above", value: pct(s.busy_above_pct) },
    { name: "resume_below_pct", label: "Resume below", value: pct(s.resume_below_pct) },
    { name: "min_free_disk_gb", label: "Min free disk", value: gb(s.min_free_disk_gb) },
    { name: "min_free_ram_gb", label: "Min free memory", value: gb(s.min_free_ram_gb) },
    { name: "start_step", label: "Start step", value: s.start_step === null ? undefined : `${s.start_step} at a time` },
    { name: "start_settle_s", label: "Start settle", value: s.start_settle_s === null ? undefined : `${s.start_settle_s} s` },
    { name: "capabilities", label: "Capabilities", value: list(s.capabilities) },
    { name: "allowed_repos", label: "Allowed repos", value: list(s.allowed_repos) },
  ];
}

export function HostSettingsSection({ h }: { h: HostT }) {
  const s = h.settings;
  return (
    <section className={SECTION}>
      <h3 className={H3}>Settings</h3>
      {s === null ? (
        <p className="rounded-[9px] bg-sunken px-4 py-3 text-[13px] text-ink-2">The settings appear after this worker is upgraded: its Bridge does not send them yet.</p>
      ) : (
        <>
          <dl className="divide-y divide-rule">
            {settingRows(s).map((r) => (
              <div key={r.name} className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-3 py-2 text-[13px]">
                <dt className="text-ink-3">{r.label}</dt>
                <dd className="num min-w-0">
                  <div className="min-w-0">{r.value ?? <span className="text-ink-3">—</span>}</div>
                  <div className="text-[12px] text-ink-3">{originOf(s, r.name) === "host.toml" ? "from host.toml" : "default"}</div>
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-1 text-[12px] text-ink-3">Read only, as the worker reports them. A setting is from host.toml when the worker names it; otherwise it is the default.</p>
        </>
      )}
    </section>
  );
}

/** The panel's body for a worker without its runs (the panel adds those). */
export function HostDetails({ h }: { h: HostT }) {
  return (
    <>
      <Facts
        items={[
          { label: "Note", value: h.why ? <span className="block truncate">{h.why}</span> : undefined, title: h.why ?? undefined },
          { label: "Scratch free", value: h.scratch_free_gb === null ? undefined : `${h.scratch_free_gb.toFixed(0)} GB` },
          { label: "Last report", value: h.report_age_s === null ? undefined : `${h.report_age_s} s before the copy` },
          { label: "torca", value: h.version ?? undefined },
          { label: "Runners", value: h.runners.map((r) => `${r.name}${r.version ? ` ${r.version}` : ""}${r.authenticated === false ? " (not logged in)" : r.available ? "" : " (missing)"}`).join(", ") || undefined },
          { label: "Tools", value: h.tools ? <span className={h.tools.ok ? "" : "block whitespace-normal text-wrong"}>{h.tools.text}</span> : undefined },
        ]}
      />
      <HostLoadSection h={h} />
      <HostSettingsSection h={h} />
    </>
  );
}
