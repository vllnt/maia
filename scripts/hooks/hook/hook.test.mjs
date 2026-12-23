import assert from "node:assert/strict";
import test from "node:test";

import { renderOutcome, skipHint } from "./hook.mjs";

void test("prints one line on success and names slow steps", () => {
  const steps = [
    { name: "Prettier", problems: [], seconds: 0.2 },
    { name: "ESLint", problems: [], seconds: 1.6 },
  ];
  assert.deepEqual(
    renderOutcome(
      "pre-commit",
      { steps, summary: "2 staged file(s) passed" },
      1.9,
    ),
    {
      lines: ["pre-commit: 2 staged file(s) passed in 1.9s; ESLint 1.6s"],
      passed: true,
    },
  );
  assert.deepEqual(
    renderOutcome("pre-commit", { steps: [], summary: "nothing staged" }, 0.1)
      .lines,
    ["pre-commit: nothing staged in 0.1s"],
  );
});

void test("prints each failing step with its problems and fix", () => {
  const steps = [
    {
      fix: "pnpm exec prettier --write a.ts",
      name: "Prettier",
      problems: ["a.ts"],
      seconds: 0.3,
    },
    { name: "ESLint", problems: [], seconds: 0.9 },
  ];
  assert.deepEqual(renderOutcome("pre-commit", { steps, summary: "" }, 1.2), {
    lines: [
      "pre-commit: Prettier failed",
      "  a.ts",
      "  Fix: pnpm exec prettier --write a.ts",
      "pre-commit: 1 of 2 check(s) failed in 1.2s.",
    ],
    passed: false,
  });
});

void test("prints what a step left unchecked, on success and failure", () => {
  const note = {
    name: "ESLint",
    notes: ["skipped 1 file(s) in apps/cli: build @maiaos/sdk first"],
    problems: [],
    seconds: 0.1,
  };
  const failing = { name: "Prettier", problems: ["a.ts"], seconds: 0.1 };
  assert.deepEqual(
    renderOutcome("pre-commit", { steps: [note], summary: "ok" }, 0.2).lines,
    [
      "pre-commit: ok in 0.2s",
      "pre-commit: ESLint: skipped 1 file(s) in apps/cli: build @maiaos/sdk first",
    ],
  );
  assert.deepEqual(
    renderOutcome("pre-commit", { steps: [note, failing], summary: "" }, 0.2)
      .lines[0],
    "pre-commit: ESLint: skipped 1 file(s) in apps/cli: build @maiaos/sdk first",
  );
});

void test("names the escape hatch for each hook", () => {
  assert.match(
    skipHint("pre-commit"),
    /git commit --no-verify.*MAIA_SKIP_HOOKS=1/u,
  );
  assert.match(skipHint("commit-msg"), /git commit --no-verify/u);
  assert.match(skipHint("pre-push"), /git push --no-verify.*CI still runs/u);
});
