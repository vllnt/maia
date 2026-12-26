import assert from "node:assert/strict";
import test from "node:test";

import { wholeHistory } from "./history-pages.mjs";

/** 120 messages, served 50 a page as `session history read` does. */
const MESSAGES = Array.from({ length: 120 }, (_, index) => ({ index }));

/** One page: the arguments' offset and limit, and the next page's offset while more remain. @param {ReadonlyArray<string>} arguments_ */
const pageOf = (arguments_) => {
  const offset = Number(arguments_[arguments_.indexOf("--offset") + 1]);
  const limit = Number(arguments_[arguments_.indexOf("--limit") + 1]);
  return {
    messages: MESSAGES.slice(offset, offset + limit),
    ...(offset + limit < MESSAGES.length ? { nextOffset: offset + limit } : {}),
  };
};

void test("wholeHistory reads every page, from a synchronous reader", () => {
  /** @type {Array<ReadonlyArray<string>>} */
  const calls = [];
  const messages = wholeHistory("s1", (arguments_) => {
    calls.push(arguments_);
    return pageOf(arguments_);
  });
  assert.deepEqual(messages, MESSAGES);
  assert.deepEqual(
    calls.map((call) => call.slice(3).join(" ")),
    [
      "s1 --limit 50 --offset 0",
      "s1 --limit 50 --offset 50",
      "s1 --limit 50 --offset 100",
    ],
  );
});

void test("wholeHistory reads every page, from an asynchronous reader", async () => {
  const messages = await /** @type {Promise<unknown>} */ (
    wholeHistory("s1", (arguments_) => Promise.resolve(pageOf(arguments_)))
  );
  assert.deepEqual(messages, MESSAGES);
});

void test("wholeHistory refuses a transcript that never ends", () => {
  assert.throws(
    () =>
      wholeHistory("s1", (arguments_) => ({
        messages: [],
        nextOffset: Number(arguments_[arguments_.indexOf("--offset") + 1]) + 50,
      })),
    /s1 holds more messages than the benchmarks read/u,
  );
});

void test("wholeHistory refuses a page that does not move on", () => {
  assert.throws(
    () => wholeHistory("s1", () => ({ messages: [], nextOffset: 0 })),
    /s1: the page at 0 names the next page at 0, not after it/u,
  );
});
