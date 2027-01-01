/** The run to show: `wanted` when it is one of the ticket's runs, else the newest (the list is newest first). Null when the ticket has none. Plain module: the browser and the tests load it. */
export const pickRun = (list: { jobKey: string }[], wanted: string | undefined | null) => list.find((r) => r.jobKey === wanted)?.jobKey ?? list[0]?.jobKey ?? null;
