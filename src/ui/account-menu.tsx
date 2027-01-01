"use client";

/**
 * The account button (a round picture and the name) at the foot of the side menu, and its list, which opens upwards:
 * Your account · Sign out. src/live/account.tsx passes what each entry does.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

const paths = {
  person: "M8 8a2.75 2.75 0 1 0 0-5.5A2.75 2.75 0 0 0 8 8ZM2.75 13.5c.6-2.5 2.6-3.75 5.25-3.75s4.65 1.25 5.25 3.75",
  out: "M6.5 2.5h-3v11h3M10 5l3 3-3 3M13 8H6.5",
};
const Glyph = ({ d }: { d: string }) => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0">
    <path d={d} />
  </svg>
);

export function AccountMenu({ name, picture, onAccount, onSignOut, startOpen = false }: { name: string; /** the round picture; left out: the first letter of the name */ picture?: ReactNode; onAccount: () => void; onSignOut: () => void; startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const rows = () => Array.from(box.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []);

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  // Arrow keys move between the entries; Esc closes and returns focus to the button; Tab leaves and closes.
  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      e.preventDefault(); // only this list closes, not the menu it stands in on a phone
      setOpen(false);
      button.current?.focus();
    } else if (e.key === "Tab") setOpen(false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const all = rows();
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    }
  };

  const entry = (label: string, glyph: string, run: () => void, tone = "text-ink") => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={() => {
        setOpen(false);
        button.current?.focus();
        run();
      }}
      className={`flex min-h-9 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-left text-[13.5px] outline-none hover:bg-sunken focus-visible:bg-sunken pointer-coarse:min-h-11 ${tone}`}
    >
      <Glyph d={glyph} />
      {label}
    </button>
  );

  return (
    <div ref={box} className="relative min-w-0" onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Account: ${name}`}
        title={name}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full items-center gap-2.5 rounded-[7px] px-1.5 text-left hover:bg-sunken focus-visible:outline-2 focus-visible:outline-accent aria-expanded:bg-sunken"
      >
        {picture ?? <span className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-[12px] font-semibold text-white">{[...name][0]?.toUpperCase() ?? "?"}</span>}
        <span className="truncate text-[13.5px] font-medium">{name}</span>
      </button>
      {open && (
        <div role="menu" aria-label="Account" className="absolute bottom-full left-0 z-40 mb-2 w-full min-w-48 rounded-[12px] bg-surface p-1.5 shadow-[0_0_0_1px_var(--color-line),0_12px_32px_rgb(0_0_0/0.12)]">
          <div className="pb-1">
            {entry("Your account", paths.person, onAccount)}
          </div>
          <div className="border-t border-rule pt-1">{entry("Sign out", paths.out, onSignOut, "text-wrong")}</div>
        </div>
      )}
    </div>
  );
}
