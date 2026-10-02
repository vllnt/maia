import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  baselineCounts,
  countTests,
  dependencyCounts,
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
  const source = [
    'void test("a", () => {});',
    'test.skip("b", () => {});',
    'it.todo("c");',
    'it.runIf(process.env.BENCH === "1")("d", () => {});',
    'describe.skipIf(isWindows)("e", () => {});',
    'test("f", { skip: true }, () => {});',
    'test("g", { skip: process.platform === "win32" }, () => {});',
    'it.each([1, 2])("h %d", () => {});',
    'xit("i", () => {});',
    "const ok = /x/u.test(value);",
    "submit(form); await(wait); split(text);",
  ].join("\n");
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
    "scripts/quality/lint-policy-baseline.json",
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
