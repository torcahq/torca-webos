/**
 * Settings → Bridges: the Bridges with their status and token summary. Admins add Bridges and create, replace or revoke tokens;
 * members see the list read-only. Clicking a Bridge opens it in the side panel (?open=bridge-<id>); its key goes to its page.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";

import { currentWorkspaceId, whoAmI } from "@/auth/workspace";
import { db } from "@/db/client";
import { bridgeTokens, isAdmin, listBridges, type BridgeView } from "@/server/bridges";
import { Card, Empty, Facts, List, ListHead, ListRow, Mono, When } from "@/ui/kit";
import { StatusBadge } from "@/ui/status";

import { AddBridgeButton, BridgeRowActions } from "./bridge-actions";
import { PeekLink } from "./peek";
import { ReadOnlyNote, SettingsPage } from "./settings";

export const bridgeWord = (s: BridgeView["status"]) => (s === "never" ? "never seen" : s);
const iso = (d: Date | null) => (d ? d.toISOString() : undefined);
const cols = "9rem 9.5rem 8rem 8rem";
/** the list keeps two facts so that the name and the three actions have room; the rest is on the Bridge's page */
const listCols = "8rem 9.5rem";
const listActions = "18rem";

export async function LiveBridges() {
  await connection();
  const admin = isAdmin(await whoAmI());
  return (
    <SettingsPage
      tab="Bridges"
      sub="Each machine that runs a torca Bridge sends its data here with its own token"
      actions={admin ? <AddBridgeButton /> : <ReadOnlyNote />}
    >
      {async (now) => {
        const rows = await listBridges(db(), await currentWorkspaceId(), now);
        const n = now.toISOString();
        return (
          <Card title="Bridges" count={rows.length} flush>
            {rows.length ? (
              <>
                <ListHead labels={["Last seen", "Token"]} columns={listCols} actionsWidth={listActions} />
                <List>
                  {rows.map((b) => (
                    <ListRow
                      key={b.id}
                      status={bridgeWord(b.status)}
                      name={
                        <PeekLink kind="bridge" id={b.id} className="block truncate hover:text-accent hover:underline aria-[current=true]:text-accent">
                          {b.name}
                        </PeekLink>
                      }
                      context={b.tokenPrefix ? (b.tokenUnused ? "token not used yet" : "token in use") : "no live token"}
                      columns={listCols} actionsWidth={listActions}
                      cells={[
                        { label: "Last seen", value: b.lastSeenAt ? <When iso={iso(b.lastSeenAt)} now={n} /> : "never" },
                        { label: "Token", value: b.tokenPrefix ? <Mono>{b.tokenPrefix}…</Mono> : undefined },
                      ]}
                      actions={admin ? <BridgeRowActions id={b.id} name={b.name} hasToken={b.liveTokens > 0} hasData={b.lastSeenAt !== null} /> : undefined}
                    />
                  ))}
                </List>
              </>
            ) : (
              <div className="px-4 py-4">
                <Empty title="No Bridge yet." action={admin ? <AddBridgeButton /> : undefined}>
                  {admin ? "Add one for each machine that runs torca, then create its token." : "An admin adds Bridges and their tokens."}
                </Empty>
              </div>
            )}
          </Card>
        );
      }}
    </SettingsPage>
  );
}

const tokenWord = { live: "live", revoked: "revoked", ended: "ended", unused: "expired" } as const;

/** The full page of one Bridge: facts and every token it had (prefix and dates only). */
export async function LiveBridge({ id }: { id: string }) {
  await connection();
  const admin = isAdmin(await whoAmI());
  return (
    <SettingsPage tab="Bridges" sub={<Link href="/settings/bridges" className="text-accent hover:underline">All Bridges</Link>}>
      {async (now) => {
        const found = await bridgeTokens(db(), await currentWorkspaceId(), id, now);
        if (!found) notFound();
        const { bridge: b, tokens } = found;
        const n = now.toISOString();
        return (
          <div className="grid gap-4">
            <Card title={b.name} meta={<StatusBadge word={bridgeWord(b.status)} />} actions={admin ? <BridgeRowActions id={b.id} name={b.name} hasToken={b.liveTokens > 0} hasData={b.lastSeenAt !== null} /> : <ReadOnlyNote />}>
              <Facts
                items={[
                  { label: "Status", value: bridgeWord(b.status) },
                  { label: "Last seen", value: b.lastSeenAt ? <When iso={iso(b.lastSeenAt)} now={n} /> : "never" },
                  { label: "Token", value: b.tokenPrefix ? <Mono>{b.tokenPrefix}…</Mono> : "no live token" },
                  { label: "Last used", value: b.lastUsedAt ? <When iso={iso(b.lastUsedAt)} now={n} /> : undefined },
                  { label: "Created", value: <When iso={iso(b.createdAt)} now={n} /> },
                  { label: "Bridge id", value: <Mono>{b.id}</Mono> },
                ]}
              />
            </Card>
            <Card title="Tokens" count={tokens.length} flush>
              {tokens.length ? (
                <>
                  <ListHead labels={["Created", "First used", "Last used", "Ends"]} columns={cols} />
                  <List>
                    {tokens.map((t) => (
                      <ListRow
                        key={t.id}
                        status={tokenWord[t.state]}
                        name={<Mono>{t.prefix}…</Mono>}
                        columns={cols}
                        cells={[
                          { label: "Created", value: <When iso={iso(t.createdAt)} now={n} /> },
                          { label: "First used", value: t.firstUsedAt ? <When iso={iso(t.firstUsedAt)} now={n} /> : undefined },
                          { label: "Last used", value: t.lastUsedAt ? <When iso={iso(t.lastUsedAt)} now={n} /> : undefined },
                          { label: t.state === "live" ? "Ends" : "Ended", value: t.endsAt ? <When iso={iso(t.endsAt)} now={n} /> : undefined },
                        ]}
                      />
                    ))}
                  </List>
                </>
              ) : (
                <div className="px-4 py-4">
                  <Empty title="No token yet.">{admin ? "Create one above; it is shown once." : "An admin creates it."}</Empty>
                </div>
              )}
            </Card>
          </div>
        );
      }}
    </SettingsPage>
  );
}
