"use client";

/**
 * "Description" and "Agent summary" of a ticket: the same two slots, in the same order, on the full page and in the
 * side panel, with the same words when there is nothing to show. The text is untrusted markdown (see ./markdown.ts).
 */
import { useEffect, useId, useRef, useState } from "react";

import { Card, Mono } from "@/ui/kit";

import { Markdown, type HeadingLevel } from "./markdown";

export type TicketTextProps = {
  /** false: the Bridge does not share ticket text */
  shared: boolean;
  /** null: not sent yet */
  body: string | null;
  /** null: no summary yet */
  summary: string | null;
};

/** Clamped to this height (px; max-h-40) until "Show all". */
const CLAMP_PX = 160;

function Note({ title, children }: { title: string; children: string }) {
  return (
    <div className="rounded-[9px] bg-sunken px-4 py-3">
      <p className="font-medium">{title}</p>
      <p className="text-[13px] text-ink-2">{children}</p>
    </div>
  );
}

/** Markdown, clamped to CLAMP_PX. "Show all" appears only when the rendered text is taller than that (re-checked on resize). */
function Clamped({ text, headingLevel }: { text: string; headingLevel: HeadingLevel }) {
  const [open, setOpen] = useState(false);
  const [tall, setTall] = useState(false);
  const inner = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    const el = inner.current;
    if (!el) return;
    const measure = () => setTall(el.offsetHeight > CLAMP_PX);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  const clamped = tall && !open;
  return (
    <div className="text-[13px] leading-relaxed break-words">
      <div id={id} className={open ? undefined : "relative max-h-40 overflow-hidden"} inert={clamped || undefined}>
        <div ref={inner}>
          <Markdown text={text} headingLevel={headingLevel} />
        </div>
        {clamped && <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-surface to-transparent" />}
      </div>
      {tall && (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
          className="inline-flex min-h-11 items-center font-medium text-accent hover:underline sm:min-h-6"
        >
          {open ? "Show less" : "Show all"}
        </button>
      )}
    </div>
  );
}

const NOT_SHARED_WHY = "This app gets titles, states and numbers only. Ask the Bridge owner to share text if you want it here.";

/** What goes under "Description". `cmd` shows the command that turns sharing on (the full page; the panel stays short). */
export function DescriptionBody({
  shared,
  body,
  cmd = false,
  headingLevel = 4,
}: Pick<TicketTextProps, "shared" | "body"> & { cmd?: boolean; headingLevel?: HeadingLevel }) {
  if (!shared)
    return (
      <>
        <Note title="This Bridge does not share ticket text.">{NOT_SHARED_WHY}</Note>
        {cmd && (
          <div className="mt-3 min-w-0 rounded-[9px] bg-ink px-3 py-2 text-white">
            <Mono className="break-words">torca web share tickets</Mono>
            <span className="text-[12.5px] text-slate-b"> # on the Bridge; takes effect on the next sync</span>
          </div>
        )}
      </>
    );
  if (body === null) return <Note title="Not received yet.">The Bridge has not sent the text of this ticket. It shows here after the next sync.</Note>;
  if (!body.trim()) return <Note title="No description.">This ticket has no body text.</Note>;
  return <Clamped key={body} text={body} headingLevel={headingLevel} />;
}

/** What goes under "Agent summary". */
export function SummaryBody({ shared, summary, headingLevel = 4 }: Pick<TicketTextProps, "shared" | "summary"> & { headingLevel?: HeadingLevel }) {
  if (!shared) return <Note title="Not shared.">Agent summaries are part of ticket text and follow the same setting.</Note>;
  if (summary === null) return <Note title="No summary yet.">An agent has not written a summary for this ticket.</Note>;
  return <Clamped key={summary} text={summary} headingLevel={headingLevel} />;
}

/** The full page: two cards (h2), Description then Agent summary; headings inside the text start at h3. The panel (h2 title, h3 sections) uses h4. */
export function TicketTextCards(p: TicketTextProps) {
  return (
    <div className="grid min-w-0 gap-4">
      <Card title="Description">
        <DescriptionBody shared={p.shared} body={p.body} cmd headingLevel={3} />
      </Card>
      <Card title="Agent summary">
        <SummaryBody shared={p.shared} summary={p.summary} headingLevel={3} />
      </Card>
    </div>
  );
}
