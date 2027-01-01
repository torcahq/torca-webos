"use client";

/**
 * The side menu on a screen too narrow to keep it open: a button in the top bar opens the same menu from the left, over
 * the page. A native modal dialog: the page behind takes no input, Esc or a click beside it closes it, and focus returns
 * to the button. Choosing a page or an account entry closes it too.
 */
import { useRef, type ReactNode } from "react";

export function NavDrawer({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" aria-label="Open menu" aria-haspopup="dialog" onClick={() => box.current?.showModal()} className="-ml-1 grid size-9 shrink-0 place-items-center rounded-[7px] text-ink-2 hover:bg-sunken pointer-coarse:size-11">
        <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
          <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
        </svg>
      </button>
      <dialog
        ref={box}
        aria-label="Menu"
        // the dialog itself is only hit beside the panel (its backdrop)
        onClick={(e) => {
          const at = e.target as HTMLElement;
          if (at === box.current || at.closest("a,[role=menuitem]")) box.current?.close();
        }}
        className="fixed inset-y-0 left-0 m-0 h-dvh max-h-none w-72 max-w-[85vw] bg-surface p-0 text-ink shadow-[0_0_0_1px_var(--color-line),12px_0_32px_rgb(0_0_0/0.12)] backdrop:bg-black/30"
      >
        <div className="flex h-full flex-col px-2 pb-3">
          <div className="flex h-14 shrink-0 items-center justify-between pl-2.5">
            <span className="text-[16px] font-semibold tracking-tight">Menu</span>
            <button type="button" aria-label="Close menu" onClick={() => box.current?.close()} className="grid size-9 place-items-center rounded-[7px] text-ink-2 hover:bg-sunken pointer-coarse:size-11">
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden>
                <path d="m4 4 8 8M12 4l-8 8" />
              </svg>
            </button>
          </div>
          {children}
        </div>
      </dialog>
    </>
  );
}
