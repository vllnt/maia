import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { budgetsPath, checkInstructionBudgets } from "./instruction-budget.mjs";

/** @param {number} count */
const lines = (count) => "rule\n".repeat(count);

/**
 * @param {Readonly<Record<string, string>>} files
 * @param {(root: string) => void} run
 */
const withFiles = (files, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-instruction-budget-"));
  try {
    Object.entries(files).forEach(([path, content]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    });
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

const files = {
  "AGENTS.md": lines(10),
  "apps/cli/AGENTS.md": lines(4),
  "apps/web/README.md": "no instruction file here\n",
};
const table = { "AGENTS.md": 10, "apps/cli/AGENTS.md": 4 };

void test("files at their budgets pass", () => {
  withFiles(files, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), []);
  });
});

void test("a file that grows past its budget fails and says to shorten it", () => {
  withFiles({ ...files, "apps/cli/AGENTS.md": lines(5) }, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), [
      "apps/cli/AGENTS.md: 5 lines, over its budget of 4; shorten it and move detail to the docs page it points at",
    ]);
  });
});

void test("a file that shrinks fails until its budget is lowered", () => {
  withFiles({ ...files, "AGENTS.md": lines(8) }, (root) => {
    assert.deepEqual(checkInstructionBudgets({ root, table }), [
      `AGENTS.md: 8 lines, under its budget of 10; lower its budget to 8 in ${budgetsPath} (budgets only go down)`,
    ]);
  });
});

void test("a new instruction file needs a budget, and a budget needs its file", () => {
  withFiles({ ...files, "services/node/AGENTS.md": lines(3) }, (root) => {
    assert.deepEqual(
      checkInstructionBudgets({
        root,
        table: { ...table, "packages/sdk/AGENTS.md": 2 },
      }),
      [
        `services/node/AGENTS.md: has no line budget; add "services/node/AGENTS.md": 3 to the budgets in ${budgetsPath}`,
        `packages/sdk/AGENTS.md: has a line budget but no file; remove its entry from ${budgetsPath}`,
      ],
    );
  });
});

void test("every AGENTS.md in the repository is at its budget", () => {
  assert.deepEqual(checkInstructionBudgets(), []);
});
