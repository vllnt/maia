import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";

import {
  isInterruption,
  throwIfInterrupted,
  withInterruptCleanup,
} from "./interrupt.mjs";

void test("turns a child that ended on Ctrl-C into an interruption", () => {
  throwIfInterrupted({});
  throwIfInterrupted({ signal: "SIGTERM" });
  throwIfInterrupted({ status: 1 });
  [{ signal: /** @type {const} */ ("SIGINT") }, { status: 130 }].forEach(
    (result) => {
      assert.throws(
        () => {
          throwIfInterrupted(result);
        },
        (error) => isInterruption(error),
      );
    },
  );
  assert.equal(isInterruption(new Error("other")), false);
});

void test("holds a SIGINT listener while the work runs, and drops it afterwards", () => {
  const before = process.listenerCount("SIGINT");
  const during = withInterruptCleanup(() => process.listenerCount("SIGINT"));
  assert.equal(during, before + 1);
  assert.equal(process.listenerCount("SIGINT"), before);
  assert.throws(() =>
    withInterruptCleanup(() => {
      throw new Error("measurement failed");
    }),
  );
  assert.equal(process.listenerCount("SIGINT"), before);
});
