/**
 * Markdown written by people and agents (ticket bodies, agent summaries) is untrusted. This is the one place it becomes
 * elements, with react-markdown's safe defaults kept (no rehype-raw: raw HTML is never parsed into elements, so no
 * `<script>`, `<iframe>`, `<style>` or `on…=` attribute can arrive) and three rules added:
 *
 *  - a link keeps its address only for http, https and mailto; anything else (`javascript:`, `data:`, `vbscript:`, `file:`,
 *    relative paths, `#anchors`) shows its text without a link;
 *  - links open in a new tab with rel="noopener noreferrer" and end in ↗ (docs/ui-rules.md);
 *  - an image never loads: it shows its alt text, so nothing is fetched from a remote address when the page opens.
 *
 * GitHub-flavoured markdown (remark-gfm): tables (scrolling sideways inside their box), bare URLs, task lists, strikethrough.
 * Autolinks become ordinary links, so they go through the same address and no-image rules.
 * Headings: every level is shown as one level, `headingLevel`, so the page's heading order never skips.
 *
 * No JSX and plain relative imports: the tests render this file with Node (src/live/markdown.test.ts).
 */
import { createElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** The address a link may keep, or "" for none. Control characters and spaces inside the scheme cannot hide one. */
export function safeHref(url: string): string {
  const flat = url.replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]/g, "");
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(flat);
  if (!m || !["http", "https", "mailto"].includes(m[1].toLowerCase())) return "";
  // the parsed, normalised address (what a browser would open), only when it parses as one
  try {
    return new URL(flat).href;
  } catch {
    return "";
  }
}

const cls = {
  p: "mb-2 last:mb-0",
  h: "mt-3 mb-1 first:mt-0 text-[13px] font-semibold",
  ul: "mb-2 list-disc pl-5 last:mb-0",
  ol: "mb-2 list-decimal pl-5 last:mb-0",
  quote: "mb-2 border-l-2 border-line pl-3 text-ink-2 last:mb-0",
  code: "rounded-[4px] bg-sunken px-1 font-mono text-[12.5px]",
  pre: "mb-2 overflow-x-auto rounded-[9px] bg-sunken p-3 font-mono text-[12.5px] last:mb-0 [&_code]:bg-transparent [&_code]:p-0",
  a: "text-accent underline-offset-2 hover:underline",
};

function tag(name: string, className: string) {
  return function Tag(props: { children?: ReactNode }) {
    return createElement(name, { className }, props.children);
  };
}

function Link(props: { href?: string; children?: ReactNode }) {
  const href = safeHref(props.href ?? "");
  if (!href) return createElement("span", null, props.children);
  return createElement("a", { className: cls.a, href, target: "_blank", rel: "noopener noreferrer" }, props.children, " ↗");
}

function Image(props: { alt?: string }) {
  return createElement("span", { className: "text-ink-3" }, props.alt ? `[image: ${props.alt}]` : "[image]");
}

export type HeadingLevel = 3 | 4;

const base = {
  p: tag("p", cls.p),
  ul: tag("ul", cls.ul),
  ol: tag("ol", cls.ol),
  blockquote: tag("blockquote", cls.quote),
  pre: tag("pre", cls.pre),
  code: tag("code", cls.code),
  del: tag("del", "text-ink-3"),
  table: function Table(props: { children?: ReactNode }) {
    return createElement("div", { className: "mb-2 max-w-full overflow-x-auto last:mb-0" }, createElement("table", { className: "border-collapse text-left" }, props.children));
  },
  th: tag("th", "border border-line bg-sunken px-2 py-1 font-semibold"),
  td: tag("td", "border border-line px-2 py-1 align-top"),
  a: Link,
  img: Image,
};

const withHeadings = (level: HeadingLevel) => {
  const h = tag(`h${level}`, cls.h);
  return { ...base, h1: h, h2: h, h3: h, h4: h, h5: h, h6: h };
};
const components = { 3: withHeadings(3), 4: withHeadings(4) };

/** The text as markdown, safe to put on any page. */
export function Markdown({ text, headingLevel = 4 }: { text: string; headingLevel?: HeadingLevel }) {
  return createElement(ReactMarkdown, { components: components[headingLevel], remarkPlugins: [remarkGfm], urlTransform: safeHref, skipHtml: true }, text);
}
