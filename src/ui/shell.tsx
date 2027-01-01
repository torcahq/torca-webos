import Link from "next/link";
import type { ReactNode } from "react";
import { Brand } from "./brand";
import { NavDrawer } from "./nav-drawer";

const icon: Record<string, ReactNode> = {
  Live: <path d="M2.5 2.5h4.5v5H2.5zM9 2.5h4.5v3H9zM9 7.5h4.5v6H9zM2.5 9.5h4.5v4H2.5z" />,
  Tickets: <path d="M2.5 4h11v2.2a1.8 1.8 0 0 0 0 3.6V12h-11V9.8a1.8 1.8 0 0 0 0-3.6zM9.5 4v8" />,
  Machines: <path d="M2.5 2.5h11v4.5h-11zM2.5 9h11v4.5h-11zM5 4.75h.01M5 11.25h.01" />,
  Queues: <path d="M2.5 4h11M2.5 8h11M2.5 12h7" />,
  Settings: <path d="M8 5.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5ZM8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4" />,
};

/** The side menu, in order. The first group needs no name. */
const groups: { name: string; items: { label: string }[] }[] = [
  { name: "", items: [{ label: "Live" }, { label: "Queues" }, { label: "Tickets" }, { label: "Machines" }] },
  { name: "", items: [{ label: "Settings" }] },
];

function Icon({ name }: { name: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {icon[name]}
    </svg>
  );
}

/** Top bar (Bridge, search, connector heartbeat), grouped side navigation with the account at its lower left corner, page header with actions at the right. */
/** What the top bar says about the Bridge: live (default), offline with its last contact, waiting for a first call, or none yet. */
export type BridgeBar = { state: "live" | "offline" | "waiting" | "none" | "loading"; name?: string; sync?: string; /** several Bridges shown at once: how many */ many?: number };

export function Shell({
  page,
  title,
  sub,
  actions,
  children,
  bridge = { state: "live" },
  links,
  navCounts,
  crumb,
  bridgeMenu,
  account,
}: {
  page: string;
  title: string;
  sub?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  bridge?: BridgeBar;
  /** the routes by label */
  links: Record<string, string>;
  /** how many records each page lists, by label */
  navCounts?: Record<string, { n: number }>;
  /** a last breadcrumb step after the Bridge (the live app's project switcher) */
  crumb?: ReactNode;
  /** the live app's Bridge menu; without it the Bridge is plain text */
  bridgeMenu?: ReactNode;
  /** the signed-in user's button, at the foot of the menu */
  account?: ReactNode;
}) {
  const name = bridge.name ?? "home";
  const dot = { live: "bg-good", offline: "bg-wrong", waiting: "bg-waiting", none: "bg-line", loading: "bg-line" }[bridge.state];
  const sync = bridge.sync ?? { live: "live", offline: "no contact", waiting: "waiting for the first call", none: "no Bridge connected", loading: "loading…" }[bridge.state];
  // the same menu in the side column and, on a narrow screen, in the drawer
  const menu = (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
            {groups.map((g, gi) => (
              <div key={gi} className={gi ? "mt-3" : ""}>
                {g.name && <p className="px-2.5 pb-1 text-[11.5px] font-medium text-ink-3">{g.name}</p>}
                {g.items.map((n) => (
                  <Link
                    key={n.label}
                    href={links[n.label] ?? "/"}
                    aria-current={n.label === page ? "page" : undefined}
                    className={`flex min-h-8 items-center gap-2.5 rounded-[7px] pointer-coarse:min-h-11 px-2.5 text-[13.5px] ${
                      n.label === page ? "bg-accent-bg font-semibold text-accent" : "text-ink-2 hover:bg-sunken hover:text-ink"
                    }`}
                  >
                    <Icon name={n.label} />
                    <span className="truncate">{n.label}</span>
                    {navCounts?.[n.label] && (
                      <span
                        className="num ml-auto min-w-5 px-1.5 text-right text-[11.5px] text-ink-3"
                      >
                        {navCounts[n.label].n.toLocaleString("en-US")}
                      </span>
                    )}
                  </Link>
                ))}
              </div>
            ))}
      </div>
      {account && <div className="shrink-0 pt-2">{account}</div>}
    </>
  );
  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="@container/top sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-surface/90 px-3 backdrop-blur">
        <div className="@[900px]/top:hidden">
          <NavDrawer>
            <nav aria-label="Main" className="flex min-h-0 flex-1 flex-col">
              {menu}
            </nav>
          </NavDrawer>
        </div>
        <Brand />
        {/* On a narrow bar the Bridge keeps only its dot, so the last step (the queue filter) has room. */}
        <span className="text-line">/</span>
        {bridgeMenu ?? (
          <span className="inline-flex min-h-8 min-w-0 items-center gap-1.5 px-2 text-[13.5px] whitespace-nowrap" title={bridge.state === "none" ? "No Bridge yet" : `${bridge.many ? `${bridge.many} Bridges` : `Bridge ${name}`}: ${sync}`}>
            <span className={`size-2 shrink-0 rounded-full ${dot}`} aria-hidden />
            <span className={`truncate ${crumb ? "hidden @[520px]/top:inline" : ""}`}>
              {bridge.state === "none" ? "No Bridge yet" : bridge.many ? `${bridge.many} Bridges` : <>Bridge <span className="font-medium">{name}</span></>}
            </span>
          </span>
        )}
        {crumb && (
          <>
            <span className="text-line">/</span>
            {crumb}
          </>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-2">
          <span
            className="hidden items-center gap-1.5 rounded-[8px] px-2 text-[12.5px] text-ink-2 @[640px]/top:inline-flex"
            title="How old the copy is that the Bridge last sent"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              className={bridge.state === "live" ? "text-good" : bridge.state === "offline" ? "text-wrong" : "text-ink-3"}
              aria-hidden
            >
              <path d="M2 8h3l2-4 2 8 2-4h3" />
            </svg>
            <span className={`num ${bridge.state === "offline" ? "font-medium text-wrong" : ""}`}>{sync}</span>
          </span>
        </div>
      </header>
      {/* A container query styles descendants only, so the grid sits inside the container. */}
      <div className="@container/page">
        <div className="grid min-h-[calc(100vh-3.5rem)] @[900px]/page:grid-cols-[13.5rem_minmax(0,1fr)]">
          <nav className="sticky top-14 z-20 hidden h-[calc(100vh-3.5rem)] flex-col self-start border-r border-line bg-surface px-2 py-3 @[900px]/page:flex" aria-label="Main">
            {menu}
          </nav>
          <main className="min-w-0 px-4 py-5 @[900px]/page:px-7">
            <div className="mb-5 flex flex-wrap items-start gap-3">
              <div className="min-w-0">
                <h1 className="text-[22px] leading-tight font-semibold tracking-tight">{title}</h1>
                {sub && <div className="mt-1 text-[13px] text-ink-2">{sub}</div>}
              </div>
              <div className="ml-auto flex flex-wrap gap-2">{actions}</div>
            </div>
            {children}
          </main>
        </div>
      </div>
    </div>
  );
}
