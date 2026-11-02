import assert from "node:assert/strict";
import test from "node:test";

import { readConnectionCapacity } from "./input.js";

const read = (cap: string) =>
  readConnectionCapacity([
    "account",
    "--expected-revision",
    "1",
    "--max-sessions",
    cap,
  ]);

void test("capacity accepts the widened bound and rejects invalid limits", () => {
  assert.equal(read("64").maxConcurrentSessions, 64);
  ["0", "65", "2.5", "-1", "invalid"].forEach((cap) => {
    assert.throws(() => read(cap), /1 to 64/u);
  });
});
