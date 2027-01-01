"use client";

/**
 * A torca command to run on the Bridge machine, with a copy button: the web app cannot approve, hold, reprioritise,
 * move tickets or make queues itself yet, so it says how. The command is text, never run from here. `then` names the
 * value the reader types after pasting: shown beside the command, never copied.
 */
import { useState } from "react";

import { copyText } from "./copy-text";

export function CommandCopy({ label, cmd, then }: { label: string; cmd: string; then?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-1 text-[13px] @[520px]:grid-cols-[10rem_minmax(0,1fr)_auto]">
      <span className="col-span-2 text-ink-2 @[520px]:col-span-1">{label}</span>
      <code className="min-w-0 truncate rounded-[6px] bg-sunken px-2 py-1 font-mono text-[12.5px]" title={then ? `${cmd} … (type ${then})` : cmd}>
        {cmd}
        {then && <span className="text-ink-3"> … {then}</span>}
      </code>
      <button
        type="button"
        onClick={async () => setSaid((await copyText(then ? `${cmd} ` : cmd)) ? "Copied" : "Select and press Ctrl+C")}
        aria-label={then ? `Copy: ${cmd}, then type ${then}` : `Copy: ${cmd}`}
        className="inline-flex min-h-7 min-w-14 items-center justify-center rounded-[7px] bg-surface px-2.5 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken pointer-coarse:min-h-11"
      >
        {said ?? "Copy"}
      </button>
    </div>
  );
}
