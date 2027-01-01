/** Server parts of a paged list: a bad or stale cursor in the URL, and the notice that records moved while paging. */
import type { ReactNode } from "react";

export { tryPage } from "@/db/paging";
import { Empty } from "@/ui/kit";

import { FirstPageLink } from "./pager";

/** Inside a list's card when its page cannot be shown: a link that is not valid, or a later page that is empty now. */
export function PageGone({ param = "cursor", bad, noun }: { param?: string; bad?: boolean; noun: string }) {
  return (
    <div className="px-4 py-4">
      <Empty title={bad ? "This page link is not valid." : "This page is empty now."} action={<FirstPageLink param={param}>Go to page 1</FirstPageLink>}>
        {bad ? `The link names a page this list did not give out. Page 1 shows the newest ${noun}.` : `The ${noun} it held changed or left the copy since you opened it.`}
      </Empty>
    </div>
  );
}

/** "Nothing matches": offers to clear the search and the filters, each on its own. */
export function NoMatch({ noun, search, filters, param = "cursor", filterKeys = [], children }: { noun: string; search?: boolean; filters?: boolean; param?: string; filterKeys?: string[]; children?: ReactNode }) {
  return (
    <div className="px-4 py-4">
      <Empty
        title={`No ${noun} match.`}
        action={
          <span className="flex flex-wrap gap-2">
            {search && (
              <FirstPageLink param={param} drop={["q"]}>
                Clear search
              </FirstPageLink>
            )}
            {filters && (
              <FirstPageLink param={param} drop={filterKeys}>
                Clear filters
              </FirstPageLink>
            )}
          </span>
        }
      >
        {children ?? (search && filters ? "Nothing matches this search with these filters." : search ? "Nothing matches this search." : "Nothing matches these filters.")}
      </Empty>
    </div>
  );
}

/** Records that changed after page 1 was read move up to page 1: say so on later pages instead of skipping them silently. */
export function MovedNotice({ n, noun, param = "cursor" }: { n: number; noun: string; param?: string }) {
  if (n <= 0) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 border-b border-rule bg-sunken px-4 py-2 text-[13px] text-ink-2">
      <span>
        <span className="num">{n >= 999 ? "999+" : n}</span> {noun} changed since you opened page 1; they moved up to page 1 and are not on this page.
      </span>
      <span className="ml-auto">
        <FirstPageLink param={param}>Page 1</FirstPageLink>
      </span>
    </div>
  );
}
