import assert from "node:assert/strict";
import test from "node:test";

import { makeSignInStatus } from "./status.js";

void test("the sign-in status starts, then tells each listener once per change until it unsubscribes", () => {
  const status = makeSignInStatus();
  const heard: string[] = [];
  const unsubscribe = status.subscribe(() => {
    heard.push(status.current());
  });
  assert.equal(status.current(), "starting");
  status.set("signed-in");
  status.set("signed-in");
  status.set("signed-out");
  unsubscribe();
  status.set("refused");
  assert.deepEqual(heard, ["signed-in", "signed-out"]);
  assert.equal(status.current(), "refused");
});
