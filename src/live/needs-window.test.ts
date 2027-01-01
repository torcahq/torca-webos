import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_PAGE_SIZE, PAGE_NUMBER_MAX, PAGE_SIZES, pageAfterResize, pageOf, pageWindow, sizeOf } from "../db/needs-window.ts";

test("size: only 10, 25 or 50; anything else is not a size", () => {
  assert.deepEqual(PAGE_SIZES, [10, 25, 50]);
  assert.equal(DEFAULT_PAGE_SIZE, 10);
  for (const ok of [10, 25, 50, "10", "25", "50"]) assert.equal(sizeOf(ok), Number(ok));
  for (const bad of [undefined, null, "", "0", "-10", "7", "100", "1000", "10.5", "1e1", " 10", "10 ", "010", "10; drop table tickets", "ten", 7, 51, NaN, {}, [10], ["10"]]) {
    assert.equal(sizeOf(bad), undefined, String(bad));
  }
});

test("page: a whole number 1 … 1,000,000; anything else is page 1", () => {
  assert.equal(pageOf("1"), 1);
  assert.equal(pageOf("3"), 3);
  assert.equal(pageOf("161"), 161);
  assert.equal(pageOf(String(PAGE_NUMBER_MAX)), PAGE_NUMBER_MAX);
  for (const bad of [undefined, null, "", "0", "-1", "1.5", "1e3", "abc", "3 ", " 3", "+3", "99999999", String(PAGE_NUMBER_MAX + 1), "3; select 1", NaN, Infinity, {}, ["3"]]) {
    assert.equal(pageOf(bad), 1, String(bad));
  }
});

test("window: the page that exists, with the offset and limit that read it", () => {
  // 1,607 tickets (3 blocked + 1,604 held) by 10 = 161 pages
  assert.deepEqual(pageWindow(1607, 3, 10), { page: 3, pages: 161, size: 10, offset: 20, limit: 10 });
  assert.deepEqual(pageWindow(1607, 161, 10), { page: 161, pages: 161, size: 10, offset: 1600, limit: 10 });
  assert.equal(pageWindow(1607, 25, 25).pages, 65);
  assert.equal(pageWindow(1607, 1, 50).pages, 33);
  assert.equal(pageWindow(1600, 1, 10).pages, 160, "an exact multiple has no empty last page");
});

test("window: a page that no longer exists is the last page; there is always at least page 1", () => {
  assert.equal(pageWindow(1607, 162, 10).page, 161);
  assert.equal(pageWindow(1607, PAGE_NUMBER_MAX, 10).offset, 1600);
  assert.equal(pageWindow(11, 2, 10).offset, 10);
  assert.equal(pageWindow(11, 3, 10).page, 2);
  for (const total of [0, -5, NaN, 1.5]) assert.deepEqual(pageWindow(total, 7, 10), { page: 1, pages: 1, size: 10, offset: 0, limit: 10 }, String(total));
  assert.equal(pageWindow(100, 0, 10).page, 1);
  assert.equal(pageWindow(100, -3, 10).page, 1);
  assert.equal(pageWindow(100, NaN, 10).page, 1);
});

test("window: the offset never reaches past the data and the limit never passes 50", () => {
  for (const size of PAGE_SIZES) {
    for (const total of [0, 1, 9, 10, 11, 49, 50, 51, 1607]) {
      for (const page of [1, 2, 3, 50, 161, 162, 1_000_000]) {
        const w = pageWindow(total, page, size);
        assert.ok(w.limit <= 50 && w.limit === size);
        assert.ok(w.offset >= 0 && w.offset < Math.max(total, 1), `${total}/${page}/${size}`);
        assert.ok(w.page >= 1 && w.page <= w.pages);
      }
    }
  }
});

test("resize: the reader stays on the page that holds the first row they were looking at", () => {
  assert.equal(pageAfterResize(1, 10, 50), 1);
  assert.equal(pageAfterResize(3, 10, 25), 1); // rows 21–30 → rows 1–25 hold row 21
  assert.equal(pageAfterResize(4, 10, 25), 2); // row 31 is on rows 26–50
  assert.equal(pageAfterResize(3, 25, 10), 6); // row 51 is the first row of page 6 at size 10
  assert.equal(pageAfterResize(2, 50, 10), 6); // row 51 again
});
