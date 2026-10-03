import assert from "node:assert/strict";
import test from "node:test";

import {
  fitPageSize,
  MAX_PAGE_SIZE,
  MIN_PAGE_SIZE,
  pageLabel,
  pageWindow,
  rangeLabel,
  repage,
} from "./pagination.js";

void test("the second of two pages of six reads as the design shows it", () => {
  const window = pageWindow({ page: 1, pageSize: 6, total: 12 });
  assert.equal(rangeLabel(window), "7–12 of 12");
  assert.equal(pageLabel(window), "2 / 2");
  assert.equal(window.hasPrevious, true);
  assert.equal(window.hasNext, false);
  assert.deepEqual([window.start, window.end], [6, 12]);
});

void test("a short last page, large totals and an empty collection", () => {
  assert.equal(
    rangeLabel(pageWindow({ page: 2, pageSize: 4, total: 10 })),
    "9–10 of 10",
  );
  const large = pageWindow({ page: 0, pageSize: 10, total: 1284 });
  assert.equal(
    `${rangeLabel(large)} · ${pageLabel(large)}`,
    "1–10 of 1,284 · 1 / 129",
  );
  const empty = pageWindow({ page: 3, pageSize: 6, total: 0 });
  assert.equal(rangeLabel(empty), "0 of 0");
  assert.equal(pageLabel(empty), "1 / 1");
  assert.equal(empty.hasNext || empty.hasPrevious, false);
});

void test("an out-of-range or fractional page clamps to a real page", () => {
  assert.equal(pageWindow({ page: 99, pageSize: 6, total: 12 }).page, 1);
  assert.equal(pageWindow({ page: -4, pageSize: 6, total: 12 }).page, 0);
  assert.equal(pageWindow({ page: 1.7, pageSize: 0, total: 3 }).pageSize, 1);
});

void test("the page size fills the measured space, within bounds", () => {
  assert.equal(fitPageSize(56 * 6 + 20, 56), 6);
  assert.equal(fitPageSize(10, 56), MIN_PAGE_SIZE);
  assert.equal(fitPageSize(0, 56), MIN_PAGE_SIZE);
  assert.equal(fitPageSize(Number.NaN, 56), MIN_PAGE_SIZE);
  assert.equal(fitPageSize(56 * 500, 56), MAX_PAGE_SIZE);
});

void test("a resize keeps the first shown item on screen", () => {
  const window = pageWindow({ page: 2, pageSize: 6, total: 40 });
  assert.equal(window.start, 12);
  const page = repage(window, 4);
  const next = pageWindow({ page, pageSize: 4, total: 40 });
  assert.ok(next.start <= 12 && 12 < next.end);
});
