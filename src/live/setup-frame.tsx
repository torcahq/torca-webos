import type { ReactNode } from "react";

import { Brand } from "@/ui/brand";

export const SETUP_STEPS = 4;

/** The frame of setup screens 2 to 4: the look of the sign-in frame, wider. */
export function SetupFrame({ step, title, children }: { step: number; title: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-4 text-ink">
      <div className="w-full max-w-[40rem] rounded-[12px] bg-surface p-6 shadow-[0_0_0_1px_var(--color-line)]">
        <Brand />
        <p className="mt-5 text-[12.5px] text-ink-small">
          Step {step} of {SETUP_STEPS}
        </p>
        <h1 className="mt-1 text-[18px] font-semibold">{title}</h1>
        <div className="mt-4">{children}</div>
      </div>
    </main>
  );
}

const btn = "inline-flex min-h-10 items-center justify-center rounded-[7px] px-4 text-[14px] font-medium pointer-coarse:min-h-11";
export const primaryBtn = `${btn} bg-ink text-white hover:bg-[#22324a]`;
export const plainBtn = `${btn} bg-surface text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken`;
