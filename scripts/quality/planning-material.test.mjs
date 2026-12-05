import assert from "node:assert/strict";
import test from "node:test";

import {
  checkPlanningMaterial,
  planningMaterialFindings,
} from "./planning-material.mjs";

/** @param {string} path */
const finding = (path) =>
  `${path}: [planning-material] planning material stays outside the public repository; keep it in private notes, run \`git rm --cached\` on it, and put a slice's status in its pull request`;

void test("names each roadmap, ledger, brainstorm, proposal and plan path with the fix", () => {
  const planning = [
    "ROADMAP.md",
    "roadmap/phase-1.md",
    ".mission/DOD.md",
    ".maia/maia.json",
    "docs/brainstorm.md",
    "docs/brainstorms/agents.mdx",
    "apps/web/ideas/next.txt",
    "PROPOSAL-sync.md",
    "services/node/plans/lease.md",
    "packages/sdk/notes.md",
    "docs/.planning/q1.md",
    "TODO.md",
  ];
  assert.deepEqual(planningMaterialFindings(planning), planning.map(finding));
});

void test("passes code, fixtures and documentation whose names only look alike", () => {
  assert.deepEqual(
    planningMaterialFindings([
      "apps/cli/src/board/plan.ts",
      "apps/cli/src/migrate/plan.ts",
      "packages/protocol/src/board/plan-effect-schema.ts",
      "scripts/quality/genericity-fixtures/planted.txt",
      "docs/getting-started/board.mdx",
      "apps/web/src/.maia/fixture.json",
      "CHANGELOG.md",
      "README.md",
    ]),
    [],
  );
});

void test("the repository tracks no planning material", () => {
  assert.deepEqual(checkPlanningMaterial(), []);
});
