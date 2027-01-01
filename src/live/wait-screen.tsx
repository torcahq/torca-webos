"use client";
/** Setup step 4: asks the server about one Bridge every 3 seconds while the tab is visible, and opens Live when data arrives. */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import { checkBridge, finishSetup } from "@/app/setup/actions";
import { Mono } from "@/ui/kit";

import { plainBtn, primaryBtn } from "./setup-frame";
import { type BridgeProgress, stalled, waitWords } from "./wait-step";

const EVERY_MS = 3000;
const OPEN_AFTER_MS = 2000;

export function WaitScreen({ bridgeId }: { bridgeId: string }) {
  const router = useRouter();
  const [p, setP] = useState<BridgeProgress>({ state: "nothing", tickets: 0, machines: 0 });
  const [lost, setLost] = useState(false); // the server no longer knows this Bridge or this admin
  const [tooLong, setTooLong] = useState(false);
  const moved = useRef(0); // (set on the first tick) when the state last moved on
  const last = useRef(p.state);

  const poll = useCallback(async () => {
    const r = await checkBridge(bridgeId);
    if (!r.ok || !r.value) return setLost(true);
    setLost(false);
    if (r.value.state !== last.current) {
      last.current = r.value.state;
      moved.current = Date.now();
    }
    setP(r.value);
  }, [bridgeId]);

  useEffect(() => {
    let off = false;
    moved.current = Date.now();
    const tick = () => {
      if (off || document.visibilityState !== "visible") return;
      void poll().then(() => !off && setTooLong(stalled(last.current, Date.now() - moved.current)));
    };
    tick();
    const id = setInterval(tick, EVERY_MS);
    document.addEventListener("visibilitychange", tick);
    return () => {
      off = true;
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [poll]);

  useEffect(() => {
    if (p.state !== "data") return;
    const id = setTimeout(() => router.push("/"), OPEN_AFTER_MS);
    return () => clearTimeout(id);
  }, [p.state, router]);

  const toLive = () => finishSetup().then(() => router.push("/"));

  return (
    <div>
      <p role="status" aria-live="polite" className="text-[14px] font-medium">
        {lost ? "This Bridge cannot be read. Go back and check it." : waitWords(p)}
      </p>
      {!lost && p.state === "hello" && (
        <p className="mt-1 text-[13px] text-ink-2">
          Now run <Mono>torca up</Mono> on that machine, also if torca runs already: it starts what is missing. If torca runs as services there, run{" "}
          <Mono>torca web run</Mono>.
        </p>
      )}
      {tooLong && !lost && (
        <div className="mt-4 rounded-[8px] bg-sunken p-3 text-[13px] text-ink-2">
          <p className="font-medium text-ink">Nothing new for 2 minutes. Check that:</p>
          <ul className="mt-1 list-disc pl-5">
            <li>The connect command was run on the Bridge machine, and its token was not refused. If it was, make a new token on the previous screen.</li>
            <li>The web address is not http while the Bridge is on another machine.</li>
            <li>
              Something runs <Mono>torca web run</Mono> (<Mono>torca up</Mono> does).
            </li>
          </ul>
        </div>
      )}
      <div className="mt-6 flex gap-2">
        <Link href="/setup/connect" className={plainBtn}>Back</Link>
        <button type="button" className={primaryBtn} onClick={toLive}>Go to Live now</button>
      </div>
    </div>
  );
}
