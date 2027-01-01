"use client";

/** What the web address is, whether the browser used it, and how to change it. Shown on setup step 2 and in Settings → General. */
import { useSyncExternalStore } from "react";

import { CopyLine } from "./copy-line";
import { sameAddress, tunnelCommand } from "./web-address";

const subscribeNever = () => () => {};
const origin = () => location.origin;

const Row = ({ label, value }: { label: string; value: string | null }) => (
  <div className="flex flex-wrap items-baseline gap-x-3">
    <dt className="w-44 shrink-0 text-[13px] text-ink-2">{label}</dt>
    <dd className="min-w-0 font-mono text-[13px] break-all">{value ?? "…"}</dd>
  </div>
);

export function WebAddressFacts({ configured, port }: { configured: string; port: string }) {
  const used = useSyncExternalStore(subscribeNever, origin, () => null);
  const differ = used !== null && !sameAddress(configured, used);
  return (
    <div className="grid gap-4">
      <dl className="grid gap-1.5">
        <Row label="Set in TORCA_WEB_URL" value={configured} />
        <Row label="Your browser used" value={used} />
      </dl>
      {differ && <p role="status" className="text-[13.5px] font-medium text-wrong">These differ. Links and sign-in use the first one.</p>}
      <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
        <section className="min-w-0">
          <h3 className="text-[14px] font-semibold">Only this computer</h3>
          <p className="mt-1 text-[13.5px] text-ink-2">Nothing to do. To open it from elsewhere, use an SSH tunnel.</p>
          <div className="mt-2">
            <CopyLine text={tunnelCommand(port)} />
          </div>
        </section>
        <section className="min-w-0">
          <h3 className="text-[14px] font-semibold">Other computers too</h3>
          <p className="mt-1 text-[13.5px] text-ink-2">
            Put an https proxy in front of it, then set TORCA_WEB_URL to that https address in the .env file next to compose.yml, and run docker compose up -d there. You can do this later.
          </p>
        </section>
      </div>
    </div>
  );
}
