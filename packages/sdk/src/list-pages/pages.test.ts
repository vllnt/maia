import assert from "node:assert/strict";
import test from "node:test";

import { Effect } from "effect";

import { readEveryPage } from "./pages.js";

/** A list of `total` numbered rows served `size` at a time, and each cursor a read named. */
const servedList = (total: number, size: number) => {
  const asked: (string | undefined)[] = [];
  const page = (afterCursor?: string) =>
    Effect.sync(() => {
      asked.push(afterCursor);
      const start = afterCursor === undefined ? 0 : Number(afterCursor);
      const items = Array.from(
        { length: Math.max(0, Math.min(size, total - start)) },
        (_, index) => start + index,
      );
      const next = start + size;
      return next < total ? { items, nextCursor: String(next) } : { items };
    });
  return { asked, page };
};

void test("reads every page after the cursor each names, to the last", () => {
  const { asked, page } = servedList(250, 100);
  const read = Effect.runSync(readEveryPage(page));
  assert.equal(read.items.length, 250);
  assert.equal(read.items.at(-1), 249);
  assert.equal(read.more, false);
  assert.deepEqual(asked, [undefined, "100", "200"]);
});

void test("stops at the most pages it may read and says the Node holds more", () => {
  const { asked, page } = servedList(250, 100);
  const read = Effect.runSync(readEveryPage(page, 2));
  assert.equal(read.items.length, 200);
  assert.equal(read.more, true);
  assert.deepEqual(asked, [undefined, "100"]);
});

void test("a page that fails fails the whole read", () => {
  const read = readEveryPage((afterCursor?: string) =>
    afterCursor === undefined
      ? Effect.succeed({ items: [1], nextCursor: "1" })
      : Effect.fail("offline" as const),
  );
  assert.deepEqual(Effect.runSync(Effect.flip(read)), "offline");
});
