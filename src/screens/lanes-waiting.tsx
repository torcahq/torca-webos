"use client";
/**
 * The line under a Bridge's lanes: "6 queues waiting for approval · 214 held", with a button that opens their lanes.
 * Open or closed is remembered in the browser (local storage), closed at first. Rules: docs/ui-rules.md "Next to start, by queue".
 */
import { useSyncExternalStore, type ReactNode } from "react";

const KEY = "torca.lanes.waiting.open";
const EVENT = "torca-lanes-waiting";

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}
function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}
function write(open: boolean) {
  try {
    window.localStorage.setItem(KEY, open ? "1" : "0");
  } catch {
    /* not remembered */
  }
  window.dispatchEvent(new Event(EVENT));
}

export function WaitingLine({ label, children }: { label: string; children: ReactNode }) {
  // closed on the server and at first paint: nothing above moves; an opened one adds its lanes below the line
  const open = useSyncExternalStore(subscribe, read, () => false);
  return (
    <div className="border-t border-rule">
      <div className="px-4 py-1">
        <button
          type="button"
          aria-expanded={open}
          onClick={() => write(!open)}
          className="inline-flex min-h-6 items-center gap-1.5 text-left text-[12.5px] text-ink-2 hover:text-ink pointer-coarse:min-h-11"
        >
          <span aria-hidden="true" className="inline-block w-3 text-ink-3">{open ? "▾" : "▸"}</span>
          <span className="num">{label}</span>
        </button>
      </div>
      {open && children}
    </div>
  );
}
