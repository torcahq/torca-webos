/**
 * Settings: one page with tabs, each with its own address. Bridges (src/live/bridges.tsx) · General · Users · Your account.
 * Admins change things; members read, and change their own password.
 */
import { desc, max } from "drizzle-orm";
import { connection } from "next/server";
import type { ReactNode } from "react";

import { access } from "@/auth/access";
import { appUrl, serverPort } from "@/auth/address";
import { whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { withWorkspace } from "@/db/workspace";
import { isAdmin } from "@/server/bridges";
import { readSettings, SETTINGS } from "@/server/settings";
import { Card, List, ListHead, ListRow, When } from "@/ui/kit";

import { LiveShell, TabLinks } from "./screens";
import { WebAddressFacts } from "./web-address-facts";
import { SettingsForm } from "./settings-form";
import { AddUserButton, PasswordForm, UserRowActions } from "./user-actions";

const TABS = [
  { label: "Bridges", href: "/settings/bridges" },
  { label: "General", href: "/settings/general" },
  { label: "Users", href: "/settings/users" },
  { label: "Your account", href: "/settings/account" },
];

export const ReadOnlyNote = () => <span className="self-center text-[12.5px] text-ink-small">Read-only: only an admin changes this</span>;

export function SettingsPage({ tab, sub, actions, children }: { tab: string; sub: ReactNode; actions?: ReactNode; children: (now: Date) => ReactNode }) {
  return (
    <LiveShell page="Settings" picker={false} title="Settings" sub={sub} actions={actions}>
      {(now) => (
        <div className="grid grid-cols-1 gap-4">
          <div className="flex">
            <TabLinks label="Tab" current={tab} items={TABS} />
          </div>
          {children(now)}
        </div>
      )}
    </LiveShell>
  );
}

async function GeneralCard({ admin }: { admin: boolean }) {
  const values = await withWorkspace(({ db, id }) => readSettings(db, id));
  return (
    <div className="grid grid-cols-1 gap-4">
      <Card title="Bridges and data" meta="how data reaches this app" flush>
        <SettingsForm specs={SETTINGS} values={values} admin={admin} />
      </Card>
      <Card title="Web address" meta="read-only">
        <WebAddressFacts configured={appUrl()} port={serverPort()} />
      </Card>
    </div>
  );
}

export async function LiveGeneral() {
  await connection();
  const admin = isAdmin(await whoAmI());
  return (
    <SettingsPage tab="General" sub="These apply to every Bridge and every screen" actions={admin ? undefined : <ReadOnlyNote />}>
      {() => <GeneralCard admin={admin} />}
    </SettingsPage>
  );
}

const cols = "9rem 9rem";
const iso = (d: Date | null) => d?.toISOString();

async function UsersCard({ admin, me, now }: { admin: boolean; me: string | null; now: Date }) {
  const d = db();
  const [rows, seen] = await Promise.all([
    d.select({ id: users.id, username: users.username, shown: users.displayUsername, role: users.role, createdAt: users.createdAt }).from(users).orderBy(users.username),
    d.select({ id: sessions.userId, at: max(sessions.updatedAt) }).from(sessions).groupBy(sessions.userId).orderBy(desc(max(sessions.updatedAt))),
  ]);
  const last = new Map(seen.map((s) => [s.id, s.at]));
  const n = now.toISOString();
  return (
    <Card title="Users" count={rows.length} flush>
      <ListHead labels={["Last active", "Added"]} columns={cols} actionsWidth={admin ? "19rem" : false} />
      <List>
        {rows.map((u) => {
          const name = u.shown || u.username || "—";
          return (
            <ListRow
              key={u.id}
              status={u.role === "admin" ? "admin" : "member"}
              name={name}
              context={u.id === me ? "you" : undefined}
              columns={cols}
              actionsWidth={admin ? "19rem" : false}
              cells={[
                { label: "Last active", value: last.get(u.id) ? <When iso={iso(last.get(u.id) ?? null)} now={n} /> : "—" },
                { label: "Added", value: <When iso={iso(u.createdAt)} now={n} /> },
              ]}
              actions={admin ? <UserRowActions id={u.id} name={name} role={u.role === "admin" ? "admin" : "member"} self={u.id === me} /> : undefined}
            />
          );
        })}
      </List>
    </Card>
  );
}

export async function LiveUsers() {
  await connection();
  const who = await whoAmI();
  const admin = isAdmin(who);
  return (
    <SettingsPage tab="Users" sub="Who can sign in. Members see everything and act on tickets; admins also manage Bridges, queues, workers and users" actions={admin ? <AddUserButton /> : <ReadOnlyNote />}>
      {(now) => <UsersCard admin={admin} me={who.userId} now={now} />}
    </SettingsPage>
  );
}

export async function LiveOwnAccount({ changed }: { changed: boolean }) {
  await connection();
  const a = await access();
  return (
    <SettingsPage tab="Your account" sub={a.ok ? `Signed in as ${a.me.userName} · ${a.me.role}` : undefined}>
      {() => (
        <Card title="Change your password" meta="signs you out everywhere else">
          <PasswordForm changed={changed} />
        </Card>
      )}
    </SettingsPage>
  );
}
