/** The Pauses and Budgets sections of Queues, as plain views over the data they are given (stories pass made-up data). */
import { Card, Empty, List, ListHead, ListRow, Meter, Mono, When } from "@/ui/kit";
import type { BudgetJson, PauseJson } from "@/db/schema";
import { usdOf } from "@/live/format";

const budgetCols = "8rem minmax(12rem,1.4fr) 6rem 7rem";
const pauseCols = "7rem 7rem";
const routeCols = "7rem 7rem";

/**
 * Budgets and pauses, sections of Queues. A route with runs not started is a line under the queue it belongs to; only
 * the routes no queue names (`routes`) are listed here.
 */
export function LimitsCards({ now, budgets, budgetsAt, pauses, routes = [] }: { now: Date; budgets: BudgetJson[]; /** when the Bridge last read them; null: not yet */ budgetsAt: string | null; pauses: PauseJson[]; routes?: { route: string; unstarted: number; seenAt: string | null }[] }) {
  const nowIso = now.toISOString();
  const reached = budgets.filter((b) => b.reached).length;
  return (
    <section aria-label="Pauses and budgets" className="grid grid-cols-1 gap-4">
      <Card
        title="Budgets"
        count={budgets.length}
        meta={budgetsAt ? <>{reached} reached · read <When iso={budgetsAt} now={nowIso} /></> : "not read yet"}
        flush
      >
        {budgets.length ? (
          <>
            <ListHead labels={["Jobs", "USD", "Window", "Resumes"]} columns={budgetCols} wide="lg" actionsWidth={false} />
            <List>
              {budgets.map((b) => (
                <ListRow
                  key={`${b.scope} ${b.window}`}
                  status={b.reached ? "paused" : "ok"}
                  name={b.scope}
                  context={b.reached ? "limit reached: nothing in this scope starts" : "under its limit"}
                  columns={budgetCols}
                  wide="lg"
                  actionsWidth={false}
                  cells={[
                    { label: "Jobs", value: b.max_jobs === null ? `${b.jobs}, no limit` : `${b.jobs} of ${b.max_jobs}` },
                    {
                      label: "USD",
                      title: b.max_usd === null ? `${usdOf(b.usd)}, no limit` : `${usdOf(b.usd)} of ${usdOf(b.max_usd)}`,
                      value: (
                        <span className="flex items-center gap-2">
                          <span className="whitespace-nowrap">{b.max_usd === null ? `${usdOf(b.usd)}, no limit` : `${usdOf(b.usd)} of ${usdOf(b.max_usd)}`}</span>
                          {b.max_usd !== null && (
                            <span className="w-full max-w-24 min-w-8">
                              <Meter value={b.usd} max={b.max_usd} warnAt={85} />
                            </span>
                          )}
                        </span>
                      ),
                    },
                    { label: "Window", value: b.window },
                    { label: "Resumes", value: b.resumes_at ? <When iso={b.resumes_at} now={nowIso} /> : undefined },
                  ]}
                />
              ))}
            </List>
          </>
        ) : (
          <div className="px-4 py-4">
            <Empty title={budgetsAt ? "No budget is set." : "Budgets have not been read yet."}>
              {budgetsAt ? (
                <>
                  To cap jobs or USD per window, add a <Mono>[[budgets]]</Mono> entry to torca&apos;s config on the Bridge machine. It shows here within a minute.
                </>
              ) : (
                "The Bridge sends them with every push."
              )}
            </Empty>
          </div>
        )}
      </Card>

      <Card title="Pauses" count={pauses.length} meta="nothing in a paused scope starts; running work finishes" flush>
        {pauses.length ? (
          <>
            <ListHead labels={["Since", "Until"]} columns={pauseCols} actionsWidth={false} />
            <List>
              {pauses.map((p, i) => (
                <ListRow
                  key={`${p.scope} ${i}`}
                  status="paused"
                  name={p.scope ?? "—"}
                  context={p.reason ?? "no reason given"}
                  columns={pauseCols}
                  actionsWidth={false}
                  cells={[
                    { label: "Since", value: p.since ? <When iso={p.since} now={nowIso} /> : undefined },
                    { label: "Until", value: p.until ? <When iso={p.until} now={nowIso} /> : "no date" },
                  ]}
                />
              ))}
            </List>
          </>
        ) : (
          <div className="px-4 py-4">
            <Empty title="Nothing is paused.">
              To stop new work from starting, run <Mono>torca pause</Mono> on the Bridge machine.
            </Empty>
          </div>
        )}
      </Card>

      {routes.length > 0 && (
        <Card title="Routes of no queue" count={routes.length} meta="runs not started on a route no queue names" flush>
          <ListHead labels={["Not started", "Seen"]} columns={routeCols} actionsWidth={false} />
          <List>
            {routes.map((r) => (
              <ListRow key={r.route} status="queued" name={r.route} context="a run waits for a host with a free slot on this route" columns={routeCols} actionsWidth={false} cells={[{ label: "Not started", value: `${r.unstarted}` }, { label: "Seen", value: <When iso={r.seenAt ?? undefined} now={nowIso} /> }]} />
            ))}
          </List>
        </Card>
      )}
    </section>
  );
}

