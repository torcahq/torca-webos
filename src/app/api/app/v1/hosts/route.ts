import { HostList } from "@/api-schema/v1";
import { asOf, hostJson, hostStatus, serve } from "@/api-schema/serve";
import { getHosts, getSync } from "@/live/data";
import { HOST_PROBLEM_WORDS } from "@/live/format";

/** GET /api/app/v1/hosts — workers as their last report says, problems first. Hosts serve every project. */
export async function GET() {
  return serve(HostList, async () => {
    const [sync, rows] = await Promise.all([getSync(), getHosts()]);
    const order = (h: (typeof rows)[number]) => (HOST_PROBLEM_WORDS.includes(hostStatus(h)) ? 0 : 1);
    rows.sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name));
    const live = rows.filter((h) => !h.stale);
    return {
      as_of: asOf(sync),
      slots: { used: live.reduce((n, h) => n + h.slotsUsed, 0), total: live.reduce((n, h) => n + h.slotsLimit, 0), hosts_reporting: live.length },
      hosts: rows.map(hostJson),
    };
  });
}
