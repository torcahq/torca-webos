"use client";

/**
 * Bridge actions on the Bridges page: Add Bridge, Create / Replace token, Rename, Revoke, Delete. Only rendered for
 * admins; the Server Actions check that again on the server.
 *
 * The clear token lives only in this component's state, from the action's answer until the box is closed. It is
 * never put in a URL, in storage or in the console.
 */
import { usePathname, useRouter } from "next/navigation";

import { copyText } from "./copy-text";
import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";

import { addBridge, createBridgeToken, deleteBridge, renameBridge, replaceBridgeToken, revokeBridge, type Result } from "@/app/settings/bridges/actions";
import type { ShownToken } from "@/server/bridges";
import { connectCommand } from "./connect-command";

const btn = {
  plain: "bg-surface text-ink shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-sunken",
  main: "bg-ink text-white hover:bg-[#22324a]",
  danger: "bg-surface text-wrong shadow-[inset_0_0_0_1px_var(--color-line)] hover:bg-wrong-bg",
  solidDanger: "bg-wrong text-white hover:brightness-110",
};
const base = "inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-[7px] px-3 text-[13.5px] font-medium whitespace-nowrap disabled:cursor-wait disabled:opacity-60 pointer-coarse:min-h-11";

export const field = "mt-1 min-h-9 w-full rounded-[7px] bg-surface px-2.5 text-[14px] shadow-[inset_0_0_0_1px_var(--color-line)] focus:outline-2 focus:outline-accent pointer-coarse:min-h-11";

export function Btn({ tone = "plain", children, ...p }: { tone?: keyof typeof btn; children: ReactNode } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`${base} ${btn[tone]}`} {...p}>
      {children}
    </button>
  );
}

/** A modal <dialog>: focus moves in, Esc closes, focus returns to the button that opened it. */
export function Dialog({ open, onClose, label, children }: { open: boolean; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label={label}
      onClose={onClose}
      className="m-auto w-[min(34rem,calc(100vw-1.5rem))] rounded-[12px] bg-surface p-0 text-ink shadow-[0_0_0_1px_var(--color-line),0_16px_48px_rgba(16,24,40,0.18)] backdrop:bg-[rgba(16,24,40,0.35)]"
    >
      {open && <div className="p-5">{children}</div>}
    </dialog>
  );
}

export function Err({ msg }: { msg: string | null }) {
  return msg ? (
    <p role="alert" className="mt-3 text-[13px] text-wrong">
      {msg}
    </p>
  ) : null;
}

/** The form that names a new Bridge. Works in a dialog or on a page. With `submit` it is a part of a page that has its own heading. */
export function AddBridgeForm({ onDone, onCancel, submit: label }: { onDone?: (b: { id: string; name: string }) => void; onCancel?: () => void; submit?: string }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await addBridge(name);
      if (r.ok) {
        setName("");
        setErr(null);
        onDone?.(r.value);
      } else setErr(r.error);
    });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {!label && (
        <>
          <h2 className="text-[16px] font-semibold">Add a Bridge</h2>
          <p className="mt-1 mb-4 text-[13px] text-ink-2">One Bridge is one machine running torca. After adding it, create its token.</p>
        </>
      )}
      <label className="block text-[13px] font-medium" htmlFor="bridge-name">
        Bridge name
      </label>
      <input
        id="bridge-name"
        autoFocus
        required
        maxLength={48}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="main"
        autoComplete="off"
        className={field}
      />
      <Err msg={err} />
      <div className={label ? "mt-3" : "mt-5 flex justify-end gap-2"}>
        {onCancel && <Btn onClick={onCancel}>Cancel</Btn>}
        <button type="submit" disabled={busy} className={`${base} ${btn.main}`}>
          {busy ? "Adding…" : (label ?? "Add Bridge")}
        </button>
      </div>
    </form>
  );
}

/** Header action: name a new Bridge. */
export function AddBridgeButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Btn tone="main" onClick={() => setOpen(true)}>
        Add Bridge
      </Btn>
      <Dialog open={open} onClose={() => setOpen(false)} label="Add a Bridge">
        <AddBridgeForm onDone={() => setOpen(false)} onCancel={() => setOpen(false)} />
      </Dialog>
    </>
  );
}

/** The token, once, with the command that uses it. Closing forgets it. Works in a dialog or on a page. */
export function TokenBox({ shown, onClose }: { shown: ShownToken; onClose?: () => void }) {
  const [copied, setCopied] = useState<"token" | "command" | "script" | null>(null);
  const [manual, setManual] = useState(false);
  // the address of this app as the browser reached it: the Bridge sends to the same place. The box only ever renders
  // in the browser (after an action), never on the server.
  const origin = typeof window === "undefined" ? "<this address>" : window.location.origin;
  const { command, scriptCommand, local, reachable } = connectCommand(origin);
  const copy = async (what: "token" | "command" | "script", text: string) => {
    if (await copyText(text)) {
      setCopied(what);
      setManual(false);
      return;
    }
    setCopied(null);
    setManual(true);
    if (what === "token") {
      const input = document.getElementById("new-token") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    }
  };
  return (
    <>
      <h2 className="text-[16px] font-semibold">Token for {shown.bridgeName}</h2>
      <p className="mt-1 text-[13px] text-ink-2">
        <strong className="font-semibold text-ink">Shown once.</strong> Copy it now: torca keeps only a hash, so nobody can show it again. If it is lost,
        replace it. An older token of this Bridge ends when this one is first used, or in 24 hours. Unused, this one ends in 7 days.
      </p>
      <p id="connect-command" className="mt-4 text-[12.5px] font-medium text-ink-3">
        1. Run this on the Bridge machine
      </p>
      <div className="mt-1 flex items-start gap-2">
        <code aria-labelledby="connect-command" className="min-h-9 min-w-0 flex-1 rounded-[7px] bg-sunken px-2.5 py-2 font-mono text-[12.5px] break-all select-all shadow-[inset_0_0_0_1px_var(--color-line)]">{command}</code>
        <Btn tone="main" onClick={() => copy("command", command)}>
          {copied === "command" ? "Copied" : "Copy command"}
        </Btn>
      </div>
      {local && <p className="mt-2 text-[12.5px] text-ink-2">For a Bridge on this machine. A Bridge on another machine needs an https address.</p>}
      {!reachable && (
        <p role="note" className="mt-2 rounded-[7px] bg-person-bg px-2.5 py-2 text-[13px] text-ink">
          <strong className="font-semibold">This address will be refused.</strong> torca sends only to https:// addresses, or to this app on its own machine. Open this app at{" "}
          <code className="text-[12.5px]">http://localhost</code> on the Bridge machine, or put it behind https, and create the token there.
        </p>
      )}
      <label className="mt-4 block text-[12.5px] font-medium text-ink-3" htmlFor="new-token">
        2. Paste the token when it asks (it is not shown)
      </label>
      <div className="mt-1 flex gap-2">
        <input
          id="new-token"
          readOnly
          value={shown.token}
          onFocus={(e) => e.currentTarget.select()}
          spellCheck={false}
          autoComplete="off"
          className="min-h-9 min-w-0 flex-1 rounded-[7px] bg-sunken px-2.5 font-mono text-[12.5px] shadow-[inset_0_0_0_1px_var(--color-line)] pointer-coarse:min-h-11"
        />
        <Btn onClick={() => copy("token", shown.token)}>
          {copied === "token" ? "Copied" : "Copy token"}
        </Btn>
      </div>
      {manual && (
        <p role="status" className="mt-2 text-[12.5px] text-ink-2">
          This browser blocked copying. Select the text and press Ctrl+C (⌘C on a Mac).
        </p>
      )}
      <p className="mt-4 text-[12.5px] font-medium text-ink-3">3. Answer what it may share (ticket texts, logs)</p>
      <p className="mt-1 text-[12.5px] text-ink-2">Press Enter at each question for the usual answer. You can change it later with <code>torca web share</code>.</p>
      <details className="mt-3">
        <summary className="cursor-pointer text-[12.5px] font-medium text-ink-3">For scripts</summary>
        <div className="mt-1 flex items-start gap-2">
          <code className="min-h-9 min-w-0 flex-1 rounded-[7px] bg-sunken px-2.5 py-2 font-mono text-[12.5px] break-all select-all shadow-[inset_0_0_0_1px_var(--color-line)]">{scriptCommand}</code>
          <Btn onClick={() => copy("script", scriptCommand)}>{copied === "script" ? "Copied" : "Copy"}</Btn>
        </div>
        <p className="mt-1 text-[12.5px] text-ink-3">Set TOKEN to the token first, for example from a secret store.</p>
      </details>
      <p className="mt-3 text-[12.5px] text-ink-3">
        <code>torca web</code> needs torca 1.12 or newer. Older versions call it <code>torca cloud</code>.
      </p>
      {onClose && (
        <div className="mt-5 flex justify-end">
          <Btn onClick={onClose}>Done, I copied it</Btn>
        </div>
      )}
    </>
  );
}

/**
 * Row actions (at the right end of a Bridge row, and on the Bridge's page), always three in this order: the token ·
 * Rename · Revoke while a token lives, else Delete.
 */
export function BridgeRowActions({ id, name, hasToken, hasData }: { id: string; name: string; hasToken: boolean; /** it has sent data: deleting asks for the name */ hasData: boolean }) {
  const [shown, setShown] = useState<ShownToken | null>(null);
  const [confirm, setConfirm] = useState<"replace" | "revoke" | "rename" | "delete" | null>(null);
  const [typed, setTyped] = useState("");
  const path = usePathname();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const token = (f: (id: string) => Promise<Result<ShownToken>>) =>
    start(async () => {
      const r = await f(id);
      setConfirm(null);
      if (r.ok) {
        setErr(null);
        setShown(r.value);
      } else setErr(r.error);
    });
  const revoke = () =>
    start(async () => {
      const r = await revokeBridge(id);
      if (r.ok) {
        setConfirm(null);
        setErr(null);
      } else setErr(r.error);
    });

  const ask = (what: "rename" | "delete") => {
    setTyped(what === "rename" ? name : "");
    setErr(null);
    setConfirm(what);
  };
  const close = () => {
    setConfirm(null);
    setErr(null);
  };
  const rename = () =>
    start(async () => {
      const r = await renameBridge(id, typed);
      if (r.ok) close();
      else setErr(r.error);
    });
  const remove = () =>
    start(async () => {
      const r = await deleteBridge(id, typed);
      if (!r.ok) return setErr(r.error);
      close();
      if (path?.endsWith(`/${id}`)) router.replace("/settings/bridges"); // its own page is gone
    });

  return (
    <span className="flex flex-wrap justify-end gap-1.5 @[640px]:flex-nowrap">
      {hasToken ? (
        <Btn onClick={() => setConfirm("replace")} disabled={busy}>
          Replace token
        </Btn>
      ) : (
        <Btn tone="main" onClick={() => token(createBridgeToken)} disabled={busy}>
          {busy ? "Creating…" : "Create token"}
        </Btn>
      )}
      <Btn onClick={() => ask("rename")} disabled={busy}>
        Rename
      </Btn>
      <Btn tone="danger" onClick={() => (hasToken ? setConfirm("revoke") : ask("delete"))} disabled={busy}>
        {hasToken ? "Revoke" : "Delete"}
      </Btn>
      {err && !confirm && (
        <span role="alert" className="basis-full text-right text-[12.5px] text-wrong">
          {err}
        </span>
      )}

      <Dialog open={confirm === "replace"} onClose={() => setConfirm(null)} label={`Replace the token of ${name}`}>
        <h2 className="text-[16px] font-semibold">Replace the token of {name}?</h2>
        <p className="mt-2 text-[13.5px] text-ink-2">
          A new token is made and shown once. The current one keeps working until the new one is first used, or for 24 hours at most. If the current
          token leaked, revoke it instead.
        </p>
        <Err msg={err} />
        <div className="mt-5 flex justify-end gap-2">
          <Btn onClick={() => setConfirm(null)}>Cancel</Btn>
          <Btn tone="main" onClick={() => token(replaceBridgeToken)} disabled={busy}>
            {busy ? "Replacing…" : "Make a new token"}
          </Btn>
        </div>
      </Dialog>

      <Dialog open={confirm === "revoke"} onClose={() => setConfirm(null)} label={`Revoke the token of ${name}`}>
        <h2 className="text-[16px] font-semibold">Revoke the token of {name}?</h2>
        <p className="mt-2 text-[13.5px] text-ink-2">
          <strong className="font-semibold text-wrong">This cannot be undone.</strong> The Bridge is refused at its next call and stops sending. To connect
          it again, create a new token and run <code className="text-[12.5px]">torca web connect</code> on it.
        </p>
        <Err msg={err} />
        <div className="mt-5 flex justify-end gap-2">
          <Btn onClick={() => setConfirm(null)}>Keep it</Btn>
          <Btn tone="solidDanger" onClick={revoke} disabled={busy}>
            {busy ? "Revoking…" : "Revoke for good"}
          </Btn>
        </div>
      </Dialog>

      <Dialog open={confirm === "rename"} onClose={close} label={`Rename ${name}`}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            rename();
          }}
        >
          <h2 className="text-[16px] font-semibold">Rename {name}</h2>
          <p className="mt-1 text-[13px] text-ink-2">Only the name changes: the Bridge stays connected and keeps its data.</p>
          <label className="mt-4 block text-[13px] font-medium" htmlFor={`rename-${id}`}>
            Name
          </label>
          <input id={`rename-${id}`} required maxLength={48} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={field} />
          <Err msg={err} />
          <div className="mt-5 flex justify-end gap-2">
            <Btn onClick={close}>Cancel</Btn>
            <button type="submit" disabled={busy || !typed.trim()} className={`${base} ${btn.main}`}>
              {busy ? "Saving…" : "Save"}
            </button>
          </div>
        </form>
      </Dialog>

      <Dialog open={confirm === "delete"} onClose={close} label={`Delete ${name}`}>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            remove();
          }}
        >
          <h2 className="text-[16px] font-semibold">Delete {name}?</h2>
          <p className="mt-2 text-[13.5px] text-ink-2">
            <strong className="font-semibold text-wrong">This cannot be undone.</strong>{" "}
            {hasData
              ? "Its tickets, runs, events and usage disappear from this site. torca on that machine keeps its own data and goes on working."
              : "This Bridge has never sent anything, so no data is lost."}
          </p>
          {hasData && (
            <>
              <label className="mt-4 block text-[13px] font-medium" htmlFor={`delete-${id}`}>
                Type <strong className="font-semibold">{name}</strong> to confirm
              </label>
              <input id={`delete-${id}`} value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className={field} />
            </>
          )}
          <Err msg={err} />
          <div className="mt-5 flex justify-end gap-2">
            <Btn onClick={close}>Keep it</Btn>
            <button type="submit" disabled={busy || (hasData && typed.trim() !== name)} className={`${base} ${btn.solidDanger}`}>
              {busy ? "Deleting…" : "Delete for good"}
            </button>
          </div>
        </form>
      </Dialog>

      <Dialog open={shown !== null} onClose={() => setShown(null)} label="New connection token">
        {shown && <TokenBox shown={shown} onClose={() => setShown(null)} />}
      </Dialog>
    </span>
  );
}
