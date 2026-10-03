import assert from "node:assert/strict";
import test from "node:test";

import { projectCounts, shortId, signInLabel, toggled } from "./labels.ts";

void test("rows name a session by a short stable ID and count each state", () => {
  assert.equal(shortId("0e1c9f7a-1b2c-4d5e-8f90-1234567890ab"), "0e1c9f7a…");
  assert.equal(shortId("thread_1"), "thread_1");
  assert.equal(
    projectCounts({
      counts: { ended: 2, live: 1, orphaned: 0, unknown: 3 },
      key: "repository:/work/app/.git",
      kind: "repository",
      name: "app",
      sessionCount: 7,
      sessions: [],
    }),
    "7 Sessions · 1 running",
  );
});

void test("a toggle adds a missing choice and removes a present one", () => {
  const once = toggled(new Set(), "a");
  assert.deepEqual([...once], ["a"]);
  assert.deepEqual([...toggled(once, "a")], []);
  assert.deepEqual([...toggled(once, "b", 1)], ["a"]);
});

void test("an account the Node has not read yet says what is unknown", () => {
  assert.equal(signInLabel.unchecked.text, "Sign-in not checked yet");
});
