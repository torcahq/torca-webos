/** What every page shows until the first Bridge is added: the three steps that bring data here. */
import Link from "next/link";

import { InstallCommands } from "./install-commands";
import { Card, Mono } from "@/ui/kit";

const steps = [
  { title: "Add your Bridge", text: "The Bridge is the machine where torca hands out tickets. Give it a name under Settings → Bridges." },
  { title: "Create its token", text: "The token lets that machine send its data here. The page shows it once, with the command to paste." },
  { title: "Connect", text: <>Run that command on the Bridge machine and paste the token. <Mono>torca up</Mono> starts sending by itself. Without it, run <Mono>torca web run</Mono>. Tickets and machines show here within a minute.</> },
];

export function Welcome({ admin }: { admin: boolean }) {
  return (
    <Card title="Connect your first Bridge">
      <p className="text-[13.5px] font-medium">No Bridge yet? Install torca on a Linux or WSL2 machine first:</p>
      <div className="mt-2 mb-5">
        <InstallCommands />
      </div>
      <ol className="grid gap-4">
        {steps.map((s, i) => (
          <li key={s.title} className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3">
            <span className="num grid size-7 place-items-center rounded-full bg-accent-bg text-[13px] font-semibold text-accent">{i + 1}</span>
            <div>
              <p className="text-[14px] leading-7 font-semibold">{s.title}</p>
              <p className="max-w-[60ch] text-[13.5px] text-ink-2">{s.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <div className="mt-5">
        {admin ? (
          <Link href="/settings/bridges" className="inline-flex min-h-9 items-center rounded-[7px] bg-ink px-3 text-[13.5px] font-medium text-white hover:bg-[#22324a] pointer-coarse:min-h-11">
            Go to Bridges
          </Link>
        ) : (
          <p className="text-[13.5px] text-ink-2">Only an admin can add a Bridge. Ask yours.</p>
        )}
      </div>
    </Card>
  );
}
