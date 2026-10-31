// Grammar cases from an earlier private harness configuration extensions/pi-goal (parseCommandArgs) at
// commit b90808fbd2e51301ab8351367c69c5166c44ead7, reduced to Maia's goal
// actions (D-069).
import assert from "node:assert/strict";
import test from "node:test";

import {
  formatGoalDetails,
  formatGoalStatus,
  goalCompletions,
  parseGoalCommand,
} from "./command.js";

void test("reads status by default and rewrites from plain prose", () => {
  assert.deepEqual(parseGoalCommand(""), { action: "status" });
  assert.deepEqual(parseGoalCommand("  SHOW "), { action: "show" });
  assert.deepEqual(parseGoalCommand("ship the dashboard"), {
    action: "rewrite",
    objective: "ship the dashboard",
  });
  assert.deepEqual(parseGoalCommand("rewrite ship it\nsafely"), {
    action: "rewrite",
    objective: "ship it\nsafely",
  });
  assert.deepEqual(parseGoalCommand("set up CI"), {
    action: "rewrite",
    objective: "set up CI",
  });
  assert.deepEqual(parseGoalCommand("pause"), { action: "pause" });
  assert.deepEqual(parseGoalCommand("done"), { action: "done" });
});

void test("rejects raw, clear, stray arguments and oversized objectives", () => {
  assert.match(
    Reflect.get(parseGoalCommand("clear"), "rejected") as string,
    /not supported/u,
  );
  assert.match(
    Reflect.get(parseGoalCommand("raw"), "rejected") as string,
    /not supported/u,
  );
  assert.deepEqual(parseGoalCommand("pause the deploy"), {
    rejected: "/goal pause takes no arguments.",
  });
  assert.deepEqual(parseGoalCommand("rewrite"), {
    rejected: "Usage: /goal rewrite <objective>",
  });
  assert.match(
    Reflect.get(parseGoalCommand("x".repeat(2049)), "rejected") as string,
    /limited to 2048/u,
  );
});

void test("completes verbs and formats goal state", () => {
  assert.deepEqual(goalCompletions("re"), [
    { label: "resume", value: "resume" },
    { label: "rewrite", value: "rewrite" },
  ]);
  assert.equal(
    formatGoalStatus({ status: "none" }),
    "No session goal. Set one with /goal <objective>.",
  );
  const goal = {
    constraints: [],
    next: "Write the test",
    objective: "Ship",
    revision: 3,
    status: "active",
    success: ["Green"],
    verification: "not_run",
  };
  assert.equal(
    formatGoalDetails(goal),
    [
      "Goal [active] revision 3: Ship",
      "Next: Write the test",
      "Verification: not_run",
      "Success:",
      "  - Green",
      "Constraints:",
      "  (none)",
    ].join("\n"),
  );
});
