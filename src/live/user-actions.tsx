"use client";

/** The forms of Settings → Users and Your account. Same dialog, field and button as the Bridges page. */
import { useActionState, useState, useTransition } from "react";

import { changePassword } from "@/app/account-actions";
import { addUser, removeUser, resetPassword, setRole, type UserResult } from "@/app/settings/users/actions";
import { PASSWORD_HINT, PASSWORD_MAX, PASSWORD_MIN, USER_ID_HINT } from "@/auth/rules";

import { Btn, Dialog, Err, field } from "./bridge-actions";

type Role = "admin" | "member";
const labelCls = "mt-4 block text-[13px] font-medium";
const hint = "mt-1 text-[12.5px] text-ink-small";
const submitCls = "inline-flex min-h-8 items-center rounded-[7px] bg-ink px-3 text-[13.5px] font-medium text-white hover:bg-[#22324a] disabled:opacity-60 pointer-coarse:min-h-11";

/** One action in a dialog: opens, runs, shows its error, closes when it worked. */
function useDialog() {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const run = (f: () => Promise<UserResult>) =>
    start(async () => {
      const r = await f();
      setErr(r.ok ? null : r.error);
      if (r.ok) setOpen(false);
    });
  return { open, err, busy, run, show: () => (setErr(null), setOpen(true)), close: () => setOpen(false) };
}

export function AddUserButton() {
  const d = useDialog();
  return (
    <>
      <Btn tone="main" onClick={d.show}>Add user</Btn>
      <Dialog open={d.open} onClose={d.close} label="Add a user">
        <form action={(f) => d.run(() => addUser(String(f.get("user") ?? "").trim(), String(f.get("password") ?? ""), f.get("role") === "admin" ? "admin" : "member"))}>
          <h2 className="text-[16px] font-semibold">Add a user</h2>
          <p className="mt-1 text-[13px] text-ink-2">Tell them the user ID and password yourself: this app sends no mail.</p>
          <label className={labelCls} htmlFor="new-user">User ID</label>
          <input id="new-user" name="user" autoFocus required maxLength={32} autoComplete="off" autoCapitalize="none" spellCheck={false} className={field} />
          <p className={hint}>{USER_ID_HINT}</p>
          <label className={labelCls} htmlFor="new-password">Password</label>
          <input id="new-password" name="password" type="password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} autoComplete="new-password" className={field} />
          <p className={hint}>{PASSWORD_HINT} They can change it under Your account.</p>
          <label className={labelCls} htmlFor="new-role">Role</label>
          <select id="new-role" name="role" defaultValue="member" className={field}>
            <option value="member">Member: sees everything, acts on tickets</option>
            <option value="admin">Admin: also Bridges, queues, workers and users</option>
          </select>
          <Err msg={d.err} />
          <div className="mt-5 flex justify-end gap-2">
            <Btn onClick={d.close}>Cancel</Btn>
            <button type="submit" disabled={d.busy} className={submitCls}>{d.busy ? "Adding…" : "Add user"}</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

export function UserRowActions({ id, name, role, self }: { id: string; name: string; role: Role; self: boolean }) {
  const reset = useDialog();
  const remove = useDialog();
  const change = useDialog();
  const other: Role = role === "admin" ? "member" : "admin";
  const own = self ? "Not for your own account" : undefined;
  return (
    <>
      <Btn onClick={reset.show} disabled={self} title={self ? "Change yours under Your account" : undefined}>Reset password</Btn>
      <Btn onClick={() => change.run(() => setRole(id, other))} disabled={self || change.busy} title={own ?? change.err ?? undefined}>Make {other}</Btn>
      <Btn tone="danger" onClick={remove.show} disabled={self} title={own}>Remove</Btn>
      <Dialog open={reset.open} onClose={reset.close} label={`New password for ${name}`}>
        <form action={(f) => reset.run(() => resetPassword(id, String(f.get("password") ?? "")))}>
          <h2 className="text-[16px] font-semibold">New password for {name}</h2>
          <p className="mt-1 text-[13px] text-ink-2">It ends every place they are signed in. Tell them the new one yourself.</p>
          <label className={labelCls} htmlFor="reset-password">Password</label>
          <input id="reset-password" name="password" type="password" autoFocus required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} autoComplete="new-password" className={field} />
          <p className={hint}>{PASSWORD_HINT}</p>
          <Err msg={reset.err} />
          <div className="mt-5 flex justify-end gap-2">
            <Btn onClick={reset.close}>Cancel</Btn>
            <button type="submit" disabled={reset.busy} className={submitCls}>{reset.busy ? "Saving…" : "Set password"}</button>
          </div>
        </form>
      </Dialog>
      <Dialog open={remove.open} onClose={remove.close} label={`Remove ${name}`}>
        <h2 className="text-[16px] font-semibold">Remove {name}?</h2>
        <p className="mt-1 text-[13px] text-ink-2">They are signed out and cannot sign in again. Tickets they approved stay as they are. This cannot be undone.</p>
        <Err msg={remove.err} />
        <div className="mt-5 flex justify-end gap-2">
          <Btn onClick={remove.close}>Cancel</Btn>
          <Btn tone="solidDanger" disabled={remove.busy} onClick={() => remove.run(() => removeUser(id))}>{remove.busy ? "Removing…" : "Remove user"}</Btn>
        </div>
      </Dialog>
    </>
  );
}

export function PasswordForm({ changed }: { changed: boolean }) {
  const [answer, act, busy] = useActionState(changePassword, null);
  return (
    <form action={act} className="max-w-[24rem]">
      <label className="block text-[13px] font-medium" htmlFor="pw-now">Current password</label>
      <input id="pw-now" name="password" type="password" required autoComplete="current-password" className={field} />
      <label className={labelCls} htmlFor="pw-next">New password</label>
      <input id="pw-next" name="next" type="password" required minLength={PASSWORD_MIN} maxLength={PASSWORD_MAX} autoComplete="new-password" className={field} />
      <p className={hint}>{PASSWORD_HINT}</p>
      <Err msg={answer?.error ?? null} />
      {changed && !answer && <p role="status" className="mt-3 text-[13px] text-good">✓ Password changed.</p>}
      <button type="submit" disabled={busy} className={`mt-4 ${submitCls}`}>{busy ? "Saving…" : "Change password"}</button>
    </form>
  );
}
