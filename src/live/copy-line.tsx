"use client";

import { useState } from "react";

import { copyText } from "./copy-text";

/** A line of command text with a Copy button. */
export function CopyLine({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "blocked">("idle");
  return (
    <div className="flex items-start gap-2">
      <code className="min-h-9 min-w-0 flex-1 rounded-[7px] bg-sunken px-2.5 py-2 font-mono text-[12.5px] break-all select-all shadow-[inset_0_0_0_1px_var(--color-line)]">{text}</code>
      <button
        type="button"
        onClick={async () => setState((await copyText(text)) ? "copied" : "blocked")}
        className="inline-flex min-h-8 shrink-0 items-center rounded-[7px] bg-surface px-3 text-[13.5px] font-medium text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11"
      >
        {state === "copied" ? "Copied" : state === "blocked" ? "Select and press Ctrl+C" : "Copy"}
      </button>
    </div>
  );
}
