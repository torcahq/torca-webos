"use client";

/**
 * The workspace settings form. One block per setting, same slots on each: label · field (with presets) · helper lines ·
 * what the value means right now. Admins edit and save; members see the same values read-only. The server checks
 * every value again (src/server/settings.ts).
 */
import { useState, useTransition } from "react";

import { saveWorkspaceSettings } from "@/app/settings/general/actions";
import { duration, pushRules } from "@/server/push-rules";
import type { SettingSpec, WorkspaceSettings } from "@/server/settings";

import { Btn } from "./bridge-actions";

const field =
  "num h-8 w-28 rounded-[7px] bg-surface px-2.5 text-[13.5px] text-ink shadow-[inset_0_0_0_1px_var(--color-line)] focus-visible:outline-2 focus-visible:outline-accent disabled:bg-sunken disabled:text-ink-2 pointer-coarse:h-11";
const chip =
  "num inline-flex min-h-7 items-center rounded-full px-2.5 text-[12.5px] shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken aria-pressed:bg-ink aria-pressed:text-white aria-pressed:shadow-none disabled:cursor-default disabled:hover:bg-transparent pointer-coarse:min-h-11";

/** One line under the push interval that says what the current value does, in plain numbers. */
function pushMeaning(s: number) {
  const r = pushRules({ pushIntervalS: s });
  return `With ${duration(s)}: a Bridge shows offline after ${duration(r.staleS)} without a push, and a restarted connector can take over after ${duration(r.takeoverS)}.`;
}

const MEANING: Partial<Record<keyof WorkspaceSettings, (v: number) => string>> = { pushIntervalS: pushMeaning };

export function SettingsForm({ specs, values, admin }: { specs: SettingSpec[]; values: WorkspaceSettings; admin: boolean }) {
  const [saved, setSaved] = useState(values);
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(specs.map((s) => [s.key, String(values[s.key])])));
  const [note, setNote] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [pending, start] = useTransition();
  /** the values before the last save, for Undo (one step) */
  const [before, setBefore] = useState<WorkspaceSettings | null>(null);

  const parsed = Object.fromEntries(specs.map((s) => [s.key, Number(draft[s.key])])) as Record<string, number>;
  const invalid = specs.filter((s) => !Number.isInteger(parsed[s.key]) || parsed[s.key] < s.min || parsed[s.key] > s.max);
  const changed = specs.filter((s) => parsed[s.key] !== saved[s.key]);

  function set(key: string, v: string) {
    setDraft((d) => ({ ...d, [key]: v }));
    setNote(null);
  }

  function save() {
    const was = saved;
    start(async () => {
      const r = await saveWorkspaceSettings(Object.fromEntries(changed.map((s) => [s.key, parsed[s.key]])));
      if (!r.ok) return setNote({ tone: "error", text: r.error });
      setSaved(r.value);
      setDraft(Object.fromEntries(specs.map((s) => [s.key, String(r.value[s.key])])));
      setNote({ tone: "ok", text: "Saved. Bridges pick up the new value at their next push." });
      setBefore(was);
    });
  }

  function undo() {
    if (!before) return;
    start(async () => {
      const r = await saveWorkspaceSettings(Object.fromEntries(specs.map((s) => [s.key, before[s.key]])));
      if (!r.ok) return setNote({ tone: "error", text: r.error });
      setSaved(r.value);
      setDraft(Object.fromEntries(specs.map((s) => [s.key, String(r.value[s.key])])));
      setNote({ tone: "ok", text: "Undone: the earlier values are back." });
      setBefore(null);
    });
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (admin && changed.length && !invalid.length) save();
      }}
    >
      {specs.map((s, i) => {
        const v = parsed[s.key];
        const bad = invalid.includes(s);
        const id = `setting-${s.key}`;
        return (
          <div key={s.key} className={`grid gap-2 px-4 py-4 ${i ? "border-t border-rule" : ""}`}>
            <div className="flex items-baseline gap-2">
              <label htmlFor={id} className="text-[13.5px] font-semibold">
                {s.label}
              </label>
              <span className="text-[12.5px] text-ink-3">
                default {duration(s.default)} · {duration(s.min)} to {duration(s.max)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={id}
                type="number"
                inputMode="numeric"
                min={s.min}
                max={s.max}
                step={1}
                value={draft[s.key]}
                disabled={!admin || pending}
                aria-invalid={bad || undefined}
                aria-describedby={`${id}-help`}
                onChange={(e) => set(s.key, e.target.value)}
                className={field}
              />
              <span className="text-[13px] text-ink-2">seconds{!bad && Number.isInteger(v) && v >= 60 ? ` (${duration(v)})` : ""}</span>
              <span className="mx-1 h-5 w-px bg-rule" aria-hidden />
              {s.presets.map((p) => (
                <button key={p} type="button" className={chip} aria-pressed={v === p} disabled={!admin || pending} onClick={() => set(s.key, String(p))}>
                  {duration(p)}
                </button>
              ))}
            </div>
            <div id={`${id}-help`} className="grid max-w-[72ch] gap-1 text-[12.5px] leading-[1.45] text-ink-3">
              {s.help.map((h) => (
                <p key={h}>{h}</p>
              ))}
              {bad ? (
                <p className="text-wrong">A whole number of seconds from {s.min} to {s.max}.</p>
              ) : (
                MEANING[s.key] && <p className="text-ink-2">{MEANING[s.key]!(v)}</p>
              )}
            </div>
          </div>
        );
      })}
      {admin && (
        <div className="flex flex-wrap items-center gap-3 border-t border-rule px-4 py-3">
          <Btn tone="main" type="submit" disabled={pending || !changed.length || invalid.length > 0}>
            {pending ? "Saving…" : "Save changes"}
          </Btn>
          {changed.length > 0 && !pending && (
            <Btn onClick={() => setDraft(Object.fromEntries(specs.map((s) => [s.key, String(saved[s.key])])))}>Discard</Btn>
          )}
          <span role="status" className={`text-[12.5px] ${note?.tone === "error" ? "text-wrong" : "text-ink-2"}`}>
            {note?.text}
          </span>
          {note?.tone === "ok" && before && !pending && (
            <button type="button" onClick={undo} className="min-h-6 text-[12.5px] font-medium text-accent hover:underline">
              Undo
            </button>
          )}
        </div>
      )}
    </form>
  );
}
