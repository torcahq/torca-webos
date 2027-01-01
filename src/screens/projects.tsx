"use client";

/**
 * A repository's panel (`?open=project-<name>`), kept for links that already exist; no list of repositories stands on
 * /queues any more (a queue is one piece of work and can cover any repository). A pure view over plain data (ProjectDetailT).
 */
import type { ProjectDetailT } from "@/api-schema/v1";
import { Facts, When } from "@/ui/kit";
import { PeekLink } from "@/live/peek";

const n = (v: number | null) => (v === null ? "—" : String(v));

/** Who set it: `cloud:<member>` is a person of this workspace; `cli` someone at the Bridge. */
const whoText = (by: string) => (by === "cli" ? "someone at the Bridge" : by.startsWith("cloud:") ? by.slice(6) : by);

/** `https://github.com/acme/api.git` → `github.com/acme/api`, as people write it; the full address on hover. */
const shortAddress = (a: string) => a.replace(/^[a-z+]+:\/\//i, "").replace(/^git@/, "").replace(/\.git$/, "");

/** The panel's body: facts, its line, its latest changes. Read-only: share, limits and budget belong to its queue. */
export function ProjectBody({ d, now }: { d: ProjectDetailT; now: string }) {
  const p = d.project;
  return (
    <div className="grid gap-4">
      <Facts
        items={[
          { label: "Address", value: d.address ? <span className="block truncate" title={d.address}>{shortAddress(d.address)}</span> : "—" },
          { label: "Base branch", value: d.base_branch ?? "—" },
          { label: "Publisher", value: d.publisher ?? "—" },
          { label: "Queue", value: p.queue ? <PeekLink kind="queue" id={p.queue.id} className="inline-flex min-h-6 items-center text-accent hover:underline pointer-coarse:min-h-11" title="Its share, limits and budget">{p.queue.name ?? p.queue.id}</PeekLink> : "—" },
          { label: "Running", value: n(p.running) },
          { label: "Ready", value: n(p.ready) },
          { label: "Held", value: n(p.held) },
        ]}
      />
      {!p.has_state && <p className="text-[13px] text-ink-2">The Bridge does not share this repository&apos;s state, so its queue and counts are not known here.</p>}
      <section>
        <h3 className="mb-1.5 text-[13px] font-semibold">Its line</h3>
        {d.line.length ? (
          <ol className="grid gap-1 text-[13px]">
            {d.line.map((t) => (
              <li key={t.id} className="flex min-h-6 gap-2">
                <span className="num w-6 text-ink-3">{t.position ?? "—"}</span>
                <PeekLink kind="ticket" id={t.id} className="flex min-h-6 min-w-0 items-center truncate text-accent hover:underline pointer-coarse:min-h-11" title={t.title}>
                  #{t.id} {t.title}
                </PeekLink>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-[13px] text-ink-2">No ticket of this repository is in line.</p>
        )}
      </section>
      <section>
        <h3 className="mb-1.5 text-[13px] font-semibold">Latest changes</h3>
        {d.history.rows.length ? (
          <ul className="grid gap-1 text-[13px]">
            {d.history.rows.map((h, i) => (
              <li key={i} className="flex min-h-6 flex-wrap gap-x-2">
                <When iso={h.at} now={now} />
                <span>{h.kind === "cloud.project_set" ? `changed ${h.changed.map((c) => ({ weight: "share", max_running: "limit" })[c] ?? c).join(", ") || "values"}` : h.kind}</span>
                {h.by && <span className="text-ink-small">by {whoText(h.by)}</span>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13px] text-ink-2">No change recorded yet.</p>
        )}
      </section>
    </div>
  );
}
