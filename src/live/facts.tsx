/** Facts both the side panel and the ticket page show about where a ticket came from. No "use client": both import it. */
import type { TicketSourceT } from "@/api-schema/v1";

import { PeekLink } from "./peek";
import { setId, sourceFull, sourceText, webHref } from "./format";

/** Source, Parent, Text version, Group and Release: the same five facts on the panel and on the ticket page. */
export function sourceFacts(t: { source: TicketSourceT | null; group: string | null; release: string | null }) {
  const text = sourceText(t.source);
  const href = webHref(t.source?.url);
  return [
    {
      label: "Source",
      title: sourceFull(t.source),
      value: !text ? undefined : href ? (
        <a className="text-accent hover:underline" href={href} target="_blank" rel="noreferrer">
          {t.source?.system ? `${t.source.system} · ` : ""}
          {text} ↗
        </a>
      ) : (
        [t.source?.system, text].filter(Boolean).join(" · ")
      ),
    },
    { label: "Parent", value: t.source?.parent ?? undefined },
    { label: "Text version", value: t.source?.rev ?? undefined },
    { label: "Group", title: t.group ?? undefined, value: t.group ? <PeekLink kind="group" id={setId(t.group)} className="text-accent hover:underline">{t.group}</PeekLink> : undefined },
    { label: "Release", title: t.release ?? undefined, value: t.release ? <PeekLink kind="release" id={setId(t.release)} className="text-accent hover:underline">{t.release}</PeekLink> : undefined },
  ];
}
