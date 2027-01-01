"use client";
/** Setup step 3: add a Bridge and make its token in one click, with the existing actions and TokenBox. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { finishSetup } from "@/app/setup/actions";
import { createBridgeToken, replaceBridgeToken, type Result } from "@/app/settings/bridges/actions";
import type { ShownToken } from "@/server/bridges";
import { AddBridgeForm, Btn, Err, TokenBox } from "./bridge-actions";
import { connectState } from "./connect-step";
import { InstallCommands } from "./install-commands";
import { plainBtn, primaryBtn } from "./setup-frame";

type Bridge = { id: string; name: string; hasToken: boolean };

export function ConnectForm({ bridge: existing }: { bridge: Bridge | null }) {
  const [installed, setInstalled] = useState<"yes" | "no" | null>(null);
  const [added, setAdded] = useState<Bridge | null>(null); // a Bridge added here: never add a second one
  const [shown, setShown] = useState<ShownToken | null>(null);
  const [failed, setFailed] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const router = useRouter();

  const bridge = added ?? existing;
  const state = connectState({ bridge, madeToken: shown !== null, tokenFailed: failed });
  const asked = bridge !== null || installed !== null;

  const token = (b: Bridge, make: (id: string) => Promise<Result<ShownToken>>) =>
    start(async () => {
      const r = await make(b.id);
      if (r.ok) {
        setShown(r.value);
        setFailed(false);
        setErr(null);
      } else {
        setFailed(true);
        setErr(r.error);
      }
    });

  const addedBridge = (b: { id: string; name: string }) => {
    const bridge = { id: b.id, name: b.name, hasToken: false };
    setAdded(bridge);
    token(bridge, createBridgeToken);
  };

  return (
    <div>
      <p className="text-[13.5px] text-ink-2">torca webOS shows what a torca Bridge sends it. The Bridge is the machine where torca hands out tickets.</p>

      {!bridge && (
        <div className="mt-4">
          <p className="text-[14px] font-medium">Is torca installed on that machine?</p>
          <div className="mt-2 flex gap-2">
            <button type="button" aria-pressed={installed === "yes"} onClick={() => setInstalled("yes")} className={installed === "yes" ? primaryBtn : plainBtn}>Yes</button>
            <button type="button" aria-pressed={installed === "no"} onClick={() => setInstalled("no")} className={installed === "no" ? primaryBtn : plainBtn}>Not yet</button>
          </div>
          {installed === "no" && (
            <div className="mt-3">
              <p className="mb-2 text-[13px] text-ink-2">Run these two commands on that machine:</p>
              <InstallCommands />
            </div>
          )}
        </div>
      )}

      {asked && (
        <div className="mt-5">
          {state === "no-bridge" && <AddBridgeForm submit="Add Bridge and make its token" onDone={addedBridge} />}

          {bridge && state !== "no-bridge" && state !== "token-made" && (
            <div>
              <p className="text-[14px]">
                Bridge: <strong className="font-semibold">{bridge.name}</strong>
              </p>
              {state === "token-failed" && (
                <p className="mt-1 text-[13px] text-ink-2">The Bridge was added, but its token was not made. Nothing is lost: try the token again.</p>
              )}
              <Err msg={err} />
              <div className="mt-3">
                {state === "has-token" ? (
                  <Btn onClick={() => token(bridge, replaceBridgeToken)} disabled={busy}>{busy ? "Making…" : "Make a new token"}</Btn>
                ) : (
                  <Btn tone="main" onClick={() => token(bridge, createBridgeToken)} disabled={busy}>{busy ? "Making…" : state === "token-failed" ? "Try the token again" : "Make its token"}</Btn>
                )}
              </div>
            </div>
          )}

          {shown && <TokenBox shown={shown} />}
        </div>
      )}

      <div className="mt-6 flex gap-2">
        {state === "token-made" && bridge && <Link href={`/setup/wait?bridge=${bridge.id}`} className={primaryBtn}>Continue</Link>}
        <button type="button" className={plainBtn} onClick={() => finishSetup().then(() => router.push("/"))}>I&apos;ll do this later</button>
      </div>
    </div>
  );
}
