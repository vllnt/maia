import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { URL } from "node:url";

import {
  baselineCounts,
  countTests,
  dependencyCounts,
  ledgerCounts,
  testCounts,
} from "./health.mjs";

/** @param {import("node:test").TestContext} context */
const createRoot = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-health-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  return root;
};

/** @param {string} root @param {string} path @param {string} content */
const put = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};

void test("counts declared, skipped and conditional tests in a source", () => {
  // A fixture file, not inline strings: the collector would count those here.
  const source = readFileSync(
    new URL("../testing/counted-tests.txt", import.meta.url),
    "utf8",
  );
  assert.deepEqual(countTests(source), {
    conditional: 3,
    declared: 7,
    skipped: 4,
  });
});

void test("counts dependencies per package and for the repository root", (context) => {
  const root = createRoot(context);
  put(
    root,
    "package.json",
    JSON.stringify({ devDependencies: { a: "1", b: "1" }, name: "maia-os" }),
  );
  put(
    root,
    "packages/sdk/package.json",
    JSON.stringify({
      dependencies: { effect: "1" },
      devDependencies: { typescript: "1" },
      name: "@maiaos/sdk",
      optionalDependencies: { fsevents: "1" },
    }),
  );
  assert.deepEqual(
    dependencyCounts(root, [{ name: "@maiaos/sdk", path: "packages/sdk" }]),
    [
      { metric: "dependencies.production", subject: "maia-os", value: 0 },
      { metric: "dependencies.development", subject: "maia-os", value: 2 },
      { metric: "dependencies.production", subject: "@maiaos/sdk", value: 2 },
      { metric: "dependencies.development", subject: "@maiaos/sdk", value: 1 },
    ],
  );
});

void test("counts the lint-policy and source-organization baselines", (context) => {
  const root = createRoot(context);
  assert.ok(
    baselineCounts(root).every((measurement) => "status" in measurement),
  );
  put(
    root,
    "scripts/quality/lint-policy/lint-policy-baseline.json",
    JSON.stringify({
      findings: ["a: finding", "b: finding"],
      sourceOrganization: {
        ["maia-source/folder-size"]: { ["services/node/src/storage"]: 51 },
        ["maia-source/layout"]: { a: 1, b: 2 },
      },
    }),
  );
  assert.deepEqual(baselineCounts(root), [
    { metric: "source.baseline.entries", value: 3 },
    { metric: "source.baseline.occurrences", value: 54 },
    { metric: "lint.baseline.findings", value: 2 },
  ]);
});

const ledgers = {
  effectBoundaries: {
    ["maia-effect/ambient-reads"]: {
      ["packages/sdk-extra/src/a.ts"]: 9,
      ["services/node/src/a.ts"]: 2,
    },
    ["maia-effect/harness-literal"]: { ["services/node/src/c.ts"]: 40 },
    ["maia-effect/promise-orchestration"]: {
      ["services/node/src/b.ts"]: 5,
    },
  },
  testQuality: {
    ["maia-test/owned-double-cast"]: { ["packages/sdk/src/a.test.ts"]: 3 },
    ["maia-test/test-sleep"]: { ["packages/sdk/src/b.test.ts"]: 4 },
  },
};

void test("counts Effect gaps and owned mocks per package from the rule ledgers", (context) => {
  const root = createRoot(context);
  const workspaces = [
    { name: "@maiaos/sdk", path: "packages/sdk" },
    { name: "@maiaos/node", path: "services/node" },
  ];
  assert.ok(
    ledgerCounts(root, workspaces).every(
      (measurement) => "status" in measurement,
    ),
  );
  put(
    root,
    "scripts/quality/lint-policy/lint-policy-baseline.json",
    JSON.stringify(ledgers),
  );
  assert.deepEqual(ledgerCounts(root, workspaces), [
    { metric: "effect.gaps", subject: "@maiaos/sdk", value: 0 },
    { metric: "effect.gaps", subject: "@maiaos/node", value: 7 },
    { metric: "tests.owned_mocks", subject: "@maiaos/sdk", value: 3 },
    { metric: "tests.owned_mocks", subject: "@maiaos/node", value: 0 },
  ]);
});

void test("counts test files per package, skipping build output and fixtures", (context) => {
  const root = createRoot(context);
  put(
    root,
    "packages/sdk/src/a.test.ts",
    'test("a", () => {});\ntest.skip("b", () => {});\n',
  );
  put(root, "packages/sdk/src/deep/b.spec.ts", 'it("c", () => {});\n');
  put(root, "packages/sdk/.test-dist/a.test.js", 'test("x", () => {});\n');
  put(root, "packages/sdk/node_modules/x/y.test.js", 'test("x", () => {});\n');
  put(root, "scripts/fixtures/z.test.mjs", 'test("x", () => {});\n');
  put(root, "scripts/x/run.test.mjs", 'void test("d", () => {});\n');
  assert.deepEqual(
    testCounts(root, [{ name: "@maiaos/sdk", path: "packages/sdk" }]),
    [
      { metric: "tests.files", subject: "@maiaos/sdk", value: 2 },
      { metric: "tests.declared", subject: "@maiaos/sdk", value: 3 },
      { metric: "tests.skipped", subject: "@maiaos/sdk", value: 1 },
      { metric: "tests.conditional", subject: "@maiaos/sdk", value: 0 },
      { metric: "tests.files", subject: "scripts", value: 1 },
      { metric: "tests.declared", subject: "scripts", value: 1 },
      { metric: "tests.skipped", subject: "scripts", value: 0 },
      { metric: "tests.conditional", subject: "scripts", value: 0 },
    ],
  );
});
