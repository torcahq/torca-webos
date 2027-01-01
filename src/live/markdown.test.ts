/** Ticket text is untrusted markdown: hostile input must come out as inert text. Run with `npm run test:api`. */
import assert from "node:assert/strict";
import { test } from "node:test";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Markdown, safeHref } from "./markdown.ts";

const html = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

test("plain markdown renders", () => {
  const out = html("# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n\n```\nblock\n```");
  assert.match(out, /<h4[^>]*>Title<\/h4>/);
  assert.match(out, /<strong>bold<\/strong>/);
  assert.match(out, /<li>one<\/li>/);
  assert.match(out, /<pre/);
});

test("raw HTML never becomes elements", () => {
  for (const evil of [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<iframe src="https://evil.example"></iframe>',
    "<style>body{display:none}</style>",
    '<a href="javascript:alert(1)" onclick="x()">hi</a>',
    "<svg onload=alert(1)></svg>",
    "text <b onmouseover=alert(1)>bold</b>",
  ]) {
    const out = html(evil);
    assert.doesNotMatch(out, /<(script|iframe|style|svg|img|b)[\s>]/i, evil);
    assert.doesNotMatch(out, /\son\w+=/i, evil);
    assert.doesNotMatch(out, /javascript:/i, evil);
  }
});

test("only http, https and mailto links keep an address", () => {
  for (const bad of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    " javascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "&#106;avascript:alert(1)",
    "data:text/html;base64,PHNjcmlwdD4=",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "//evil.example/x",
    "/relative",
    "#anchor",
    "ftp://example.org/x",
  ]) {
    const out = html(`[click](<${bad}>)`);
    assert.doesNotMatch(out, /<a[\s>]/, bad);
    assert.doesNotMatch(out, /href=/, bad);
    assert.match(out, /click/);
    assert.equal(safeHref(bad), "", bad);
  }
  assert.doesNotMatch(html("[x](javascript:alert(1))"), /<a[\s>]|href=/);
  assert.doesNotMatch(html("<javascript:alert(1)>"), /href=/);
});

test("allowed links open in a new tab with rel=noopener noreferrer and end in ↗", () => {
  for (const ok of ["https://example.org/a?b=1", "http://example.org", "mailto:someone@example.com"]) {
    const out = html(`[go](${ok})`);
    assert.match(out, /<a [^>]*href="[^"]+"/);
    assert.match(out, /target="_blank"/);
    assert.match(out, /rel="noopener noreferrer"/);
    assert.match(out, /go ↗<\/a>/);
  }
  // an autolinked address (GFM is off, so only <…> forms link) is treated the same
  const auto = html("<https://example.org/x>");
  assert.match(auto, /rel="noopener noreferrer"/);
});

test("images are never loaded", () => {
  for (const img of ["![logo](https://tracker.example/pixel.png)", "![](https://tracker.example/p.gif)", "![x](data:image/png;base64,AAAA)", "[![b](https://t.example/b.png)](https://example.org)"]) {
    const out = html(img);
    assert.doesNotMatch(out, /<img|<picture|<source|src=/i, img);
  }
  assert.match(html("![logo](https://tracker.example/pixel.png)"), /\[image: logo\]/);
});

test("text is escaped, not interpreted", () => {
  const out = html('a < b && "c" > d');
  assert.doesNotMatch(out, /<b[\s>]/);
  assert.match(out, /&lt;|&amp;/);
});

test("GFM: tables scroll inside a box, strikethrough, task lists", () => {
  const out = html("| a | b |\n|---|---|\n| 1 | 2 |\n\n~~gone~~\n\n- [x] done\n- [ ] todo");
  assert.match(out, /<div class="[^"]*overflow-x-auto[^"]*"><table/);
  assert.match(out, /<th[^>]*>a<\/th>/);
  assert.match(out, /<del[^>]*>gone<\/del>/);
  assert.match(out, /<input[^>]*type="checkbox"[^>]*disabled/);
});

test("GFM: bare URLs become safe links", () => {
  const out = html("see https://example.com/x and www.example.org and me@example.com");
  assert.match(out, /<a [^>]*href="https:\/\/example\.com\/x"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
  assert.match(out, /href="http:\/\/www\.example\.org\/"/);
  assert.match(out, /href="mailto:me@example\.com"/);
});

test("GFM: hostile autolinks and images stay inert", () => {
  for (const evil of ["<javascript:alert(1)>", "<data:text/html,<script>alert(1)</script>>", "javascript:alert(1)", "[x]: javascript:alert(1)\n\n[x]", "![p](https://evil.example/p.png)", "<https://evil.example/p.png>\n\n![a|b](x)"]) {
    const out = html(evil);
    assert.doesNotMatch(out, /href="(javascript|data|vbscript|file):/i, evil);
    assert.doesNotMatch(out, /<img|<script|\ssrc=/i, evil);
  }
});

test("headings all use the one level asked for", () => {
  assert.match(renderToStaticMarkup(createElement(Markdown, { text: "# A\n\n#### B", headingLevel: 3 })), /<h3[^>]*>A<\/h3>\s*<h3[^>]*>B<\/h3>/);
  assert.doesNotMatch(html("# A"), /<h[123]/);
});
