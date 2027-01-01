"use client";

/**
 * What a page shows while its data loads: the same frame as LiveShell (side menu with the opened page marked, top bar,
 * page title) and a placeholder where the content goes. So moving between pages changes only the content area, never
 * the whole screen. The top bar's Bridge and menu counts are the last ones LiveShell drew (ShellMemo), kept in
 * this module for the life of the tab.
 */
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { Shell, type BridgeBar } from "@/ui/shell";

import { LiveAccount } from "./account";
import { LINKS } from "./links";

type Memo = { me?: string; bridge?: BridgeBar; navCounts?: Record<string, { n: number }> };
let last: Memo = {};

/** Rendered by LiveShell: remembers its top-bar values for the next loading frame. Draws nothing. */
export function ShellMemo(m: Memo) {
  useEffect(() => {
    last = m;
  });
  return null;
}

/** The menu entry a path belongs to: the longest route that is a prefix of it ("/tickets/12" → Tickets). */
function pageOf(path: string): keyof typeof LINKS {
  let best: keyof typeof LINKS = "Live";
  for (const [label, href] of Object.entries(LINKS) as [keyof typeof LINKS, string][])
    if (href !== "/" && (path === href || path.startsWith(`${href}/`)) && href.length > LINKS[best].length) best = label;
  return best;
}

export function LiveLoadingFrame() {
  const path = usePathname() ?? "/";
  const project = useSearchParams()?.get("project") ?? undefined;
  const page = pageOf(path);
  const links = Object.fromEntries(
    Object.entries(LINKS).map(([k, v]) => [k, project ? `${v}?project=${encodeURIComponent(project)}` : v]),
  );
  return (
    <Shell
      page={page}
      title={page === "Live" && path !== "/" ? "Loading" : page}
      bridge={last.bridge ? { ...last.bridge } : { state: "loading", name: "…", sync: "loading…" }}
      links={links}
      navCounts={last.navCounts}
      account={last.me ? <LiveAccount name={last.me} /> : <span className="block min-h-11" />}
    >
      <div aria-busy="true" aria-label="Loading" className="grid gap-4">
        <div className="h-28 animate-pulse rounded-[12px] bg-surface ring-1 ring-line" />
        <div className="h-64 animate-pulse rounded-[12px] bg-surface ring-1 ring-line" />
      </div>
    </Shell>
  );
}
