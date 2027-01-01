"use client";

/** The two forms seen before signing in: sign in, and the first account. One frame, the same fields in the same order. */
import { useActionState, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { setUp, signIn } from "@/app/account-actions";
import { PASSWORD_HINT, PASSWORD_MAX, PASSWORD_MIN, USER_ID_HINT } from "@/auth/rules";

import { Brand } from "@/ui/brand";

import { Err, field } from "./bridge-actions";
import { CODE_MAX, codeFromHash } from "./setup-link";

const labelCls = "mt-4 block text-[13px] font-medium";
const hint = "mt-1 text-[12.5px] text-ink-small";

const subscribeNever = () => () => {};
let taken: string | null | undefined;
/** The code in the address, read once: the fragment is then taken out of the address, so neither history nor a reload keeps it. */
function linkCode(): string | null {
  if (taken === undefined) {
    taken = codeFromHash(location.hash);
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  }
  return taken;
}

function Frame({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-canvas p-4 text-ink">
      <div className="w-full max-w-[24rem] rounded-[12px] bg-surface p-6 shadow-[0_0_0_1px_var(--color-line)]">
        <Brand />
        <h1 className="mt-5 text-[18px] font-semibold">{title}</h1>
        <p className="mt-1 text-[13.5px] text-ink-2">{text}</p>
        {children}
      </div>
    </main>
  );
}

const Go = ({ busy, children }: { busy: boolean; children: string }) => (
  <button type="submit" disabled={busy} className="mt-5 inline-flex min-h-10 w-full items-center justify-center rounded-[7px] bg-ink px-3 text-[14px] font-medium text-white hover:bg-[#22324a] disabled:opacity-60 pointer-coarse:min-h-11">
    {busy ? "One moment…" : children}
  </button>
);

export function SignInForm() {
  const [answer, act, busy] = useActionState(signIn, null);
  return (
    <Frame title="Sign in" text="Use the user ID and password your admin gave you.">
      <form action={act}>
        <label className={labelCls} htmlFor="user">User ID</label>
        <input id="user" name="user" autoFocus required maxLength={32} autoComplete="username" autoCapitalize="none" spellCheck={false} className={field} />
        <label className={labelCls} htmlFor="password">Password</label>
        <input id="password" name="password" type="password" required maxLength={PASSWORD_MAX} autoComplete="current-password" className={field} />
        <Err msg={answer?.error ?? null} />
        <Go busy={busy}>Sign in</Go>
      </form>
    </Frame>
  );
}

export function SetUpForm() {
  const [answer, act, busy] = useActionState(setUp, null);
  const link = useSyncExternalStore(subscribeNever, linkCode, () => undefined); // undefined: the server, and the first paint
  const ready = link !== undefined;
  const [typed, setCode] = useState<string | null>(null);
  const [user, setUser] = useState("");
  const [changing, setChanging] = useState(false);
  const [show, setShow] = useState(false);
  const codeBox = useRef<HTMLInputElement>(null);
  const userBox = useRef<HTMLInputElement>(null);
  const code = typed ?? link ?? "";
  const fromLink = !!link && !changing && typed === null;
  useEffect(() => {
    if (ready) (link ? userBox : codeBox).current?.focus();
  }, [ready, link]);
  useEffect(() => {
    if (answer?.wrongCode) codeBox.current?.focus();
  }, [answer]);
  // a wrong code shows the field again; the other errors leave everything as it is
  const showLink = fromLink && !answer?.wrongCode;
  return (
    <Frame title="Set up torca webOS" text="This makes the first account, an admin. Nobody can sign up by themselves: an admin adds the others under Settings → Users.">
      <form action={act}>
        <input type="hidden" name="code" value={code} />
        {/* one slot, one height, so nothing moves when the code arrives */}
        <div className="mt-4">
          {showLink ? <span id="code-label" className="block text-[13px] font-medium">Setup code</span> : <label className="block text-[13px] font-medium" htmlFor="code">Setup code</label>}
          <div className="mt-1 h-9 pointer-coarse:h-11">
            {showLink ? (
              <div role="group" aria-labelledby="code-label" className="flex h-full items-center justify-between gap-2 text-[13.5px]">
                <span>Setup code from the link ✓</span>
                <button
                  type="button"
                  onClick={() => {
                    setChanging(true);
                    setTimeout(() => codeBox.current?.focus());
                  }}
                  className="min-h-9 rounded-[7px] px-2.5 text-[13px] font-medium text-accent shadow-[inset_0_0_0_1px_var(--color-line)] focus:outline-2 focus:outline-accent pointer-coarse:min-h-11"
                >
                  Change
                </button>
              </div>
            ) : (
              <input
                id="code"
                ref={codeBox}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
                maxLength={CODE_MAX}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                placeholder="XXXX-XXXX-XXXX"
                aria-invalid={answer?.wrongCode || undefined}
                aria-describedby="code-hint"
                className={`${field} mt-0! h-full font-mono ${ready ? "" : "invisible"}`}
              />
            )}
          </div>
          <p id="code-hint" className={`${hint} min-h-[3.75rem]`}>
            {ready && !showLink ? "It is in the link the installer printed. Or run on the server: docker compose exec web torca-webos setup-code" : null}
          </p>
        </div>
        <label className="block text-[13px] font-medium" htmlFor="user">User ID</label>
        <input id="user" name="user" ref={userBox} value={user} onChange={(e) => setUser(e.target.value)} required maxLength={32} autoComplete="username" autoCapitalize="none" spellCheck={false} className={field} />
        <p className={hint}>{USER_ID_HINT}</p>
        <label className={labelCls} htmlFor="password">Password</label>
        <div className="flex items-center gap-2">
          <input id="password" name="password" type={show ? "text" : "password"} required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} autoComplete="new-password" className={field} />
          <button
            type="button"
            aria-pressed={show}
            onClick={() => setShow(!show)}
            className="mt-1 min-h-9 shrink-0 rounded-[7px] px-2.5 text-[13px] font-medium shadow-[inset_0_0_0_1px_var(--color-line)] focus:outline-2 focus:outline-accent aria-pressed:bg-canvas pointer-coarse:min-h-11"
          >
            Show
          </button>
        </div>
        <p className={hint}>{PASSWORD_HINT}</p>
        <Err msg={answer?.error ?? null} />
        <Go busy={busy}>Create admin account</Go>
      </form>
    </Frame>
  );
}
