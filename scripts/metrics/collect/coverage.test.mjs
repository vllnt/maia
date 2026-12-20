import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  coverageCommand,
  coverageMeasurements,
  coverageOf,
  lcovTotals,
} from "./coverage.mjs";

const report = `TN:
SF:src/a.ts
FN:1,a
LF:10
LH:8
BRF:4
BRH:1
end_of_record
SF:src/b.ts
LF:5
LH:5
BRF:0
BRH:0
end_of_record
`;

void test("sums lcov line and branch totals across files", () => {
  assert.deepEqual(lcovTotals(report), {
    branchesFound: 4,
    branchesHit: 1,
    linesFound: 15,
    linesHit: 13,
  });
});

void test("reports percentages with two decimals, or why there is none", () => {
  assert.deepEqual(coverageOf(lcovTotals(report), "@maiaos/sdk"), [
    { metric: "coverage.lines", subject: "@maiaos/sdk", value: 86.67 },
    { metric: "coverage.branches", subject: "@maiaos/sdk", value: 25 },
  ]);
  assert.deepEqual(
    coverageOf(lcovTotals("TN:\n"), "@maiaos/sdk").map(
      (measurement) => "status" in measurement,
    ),
    [true, true],
  );
});

const runner = "node --import ../../scripts/lib/test-environment.mjs --test";

void test("turns coverage on in a package's own node:test or Vitest command", () => {
  const compiled = `tsc --project tsconfig.test.json && ${runner} --test-concurrency=2 ".test-dist/**/*.test.js"`;
  const nodeCommand = coverageCommand(compiled) ?? "";
  assert.match(nodeCommand, /^node -e ".+mkdirSync\('coverage'\)" && tsc /u);
  assert.match(
    nodeCommand,
    /--test --experimental-test-coverage .+--test-reporter-destination=coverage\/lcov\.info --test-concurrency=2 /u,
  );
  assert.equal(
    coverageCommand("vitest run --maxWorkers=2 src"),
    'vitest run --maxWorkers=2 src --coverage.enabled --coverage.provider=v8 --coverage.reporter=lcovonly --coverage.reporter=text-summary --coverage.reportsDirectory=coverage --coverage.exclude="**/testing/**"',
  );
  const extensions = coverageCommand(
    'node --import ../scripts/lib/test-environment.mjs --test "*/*/**/*.test.ts"',
  );
  assert.match(
    extensions ?? "",
    /&& node --import \.\.\/scripts\/lib\/test-environment\.mjs --test --experimental-test-coverage .+ "\*\/\*\/\*\*\/\*\.test\.ts"$/u,
  );
  assert.equal(coverageCommand("jest --ci"), undefined);
});

/** @param {string} root @param {string} path @param {string} text */
const put = (root, path, text) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** @param {string} root @param {string} name @param {Record<string, string>} scripts */
const putPackage = (root, name, scripts) => {
  put(root, `packages/${name}/package.json`, JSON.stringify({ name, scripts }));
};

/** A fixture repository: a no-op preload and three packages. @param {string} root */
const prepare = (root) => {
  put(root, "scripts/lib/test-environment.mjs", "export {};\n");
  put(
    root,
    "packages/covered/lib.mjs",
    "export const sign = (value) => {\n  if (value < 0) {\n    return -1;\n  }\n  return 1;\n};\n",
  );
  put(
    root,
    "packages/covered/lib.test.mjs",
    'import assert from "node:assert/strict";\nimport test from "node:test";\nimport { sign } from "./lib.mjs";\ntest("home", () => { assert.equal(process.env.MAIA_HOME, "/fixture-home"); assert.equal(sign(2), 1); });\n',
  );
  putPackage(root, "covered", {
    test: "pnpm test:unit",
    ["test:unit"]: `${runner} lib.test.mjs`,
  });
  put(
    root,
    "packages/failing/fail.test.mjs",
    'import test from "node:test";\ntest("fails", () => { throw new Error("no"); });\n',
  );
  putPackage(root, "failing", { test: `${runner} fail.test.mjs` });
  putPackage(root, "jest", { test: "jest --ci" });
  putPackage(root, "untested", {});
};

const failed = "the test suite with coverage exited 1";
const noRunner = "its test script uses a runner without a coverage form";

void test("runs each package's suite with coverage and the throwaway home", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-metrics-coverage-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  prepare(root);
  const measurements = coverageMeasurements({
    home: "/fixture-home",
    root,
    workspaces: ["covered", "failing", "jest", "untested"].map((name) => ({
      name,
      path: `packages/${name}`,
    })),
  });
  assert.deepEqual(
    measurements.map((measurement) => [
      measurement.subject,
      "value" in measurement ? measurement.value : measurement.reason,
    ]),
    [
      ["covered", 66.67],
      ["covered", 66.67],
      ["failing", failed],
      ["failing", failed],
      ["jest", noRunner],
      ["jest", noRunner],
    ],
  );
});
