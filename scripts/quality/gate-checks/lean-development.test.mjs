import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import { checkLeanDevelopment, rules } from "./lean-development.mjs";

const ci = ".github/workflows/ci.yml";
const rootPackage = "package.json";
const nodePackage = "services/node/package.json";
const typecheck =
  "tsc --noEmit --incremental --tsBuildInfoFile node_modules/.cache/tsc/a.tsbuildinfo";
/** @type {Record<string, string>} */
const scripts = {
  lint: "eslint src --cache --cache-location node_modules/.cache/eslint/",
  test: "vitest run --maxWorkers=2",
  ["test:tooling"]: 'node --test --test-concurrency=2 "scripts/**/*.test.mjs"',
  typecheck,
};

/** The root package.json with some scripts replaced. @param {Record<string, string>} changes */
const package_ = (changes) => ({
  [rootPackage]: JSON.stringify({ scripts: { ...scripts, ...changes } }),
});

/** A workflow whose second step runs `run`. @param {string} run */
const workflow = (run) => `jobs:
  test:
    steps:
      - name: Plan
        run: node scripts/quality/change-scope.mjs plan
      - name: Unit tests
        run: ${JSON.stringify(run)}
`;

/** A repository that holds every default, as text by path. */
const baseline = {
  ...package_({}),
  [ci]: workflow("pnpm exec vitest run --maxWorkers=50%"),
  [nodePackage]: JSON.stringify({
    scripts: {
      lint: "NODE_OPTIONS=--max-old-space-size=4096 eslint . --cache",
    },
  }),
  ["pnpm-workspace.yaml"]:
    "packages:\n  - services/node\npackageImportMethod: clone-or-copy\n",
  ["turbo.json"]: '{\n  "concurrency": "2"\n}\n',
};

/**
 * The findings for the baseline repository with some files replaced.
 * @param {Record<string, string>} changes @param {ReadonlyArray<import("./lean-development.mjs").Rule>} [selected]
 */
const findingsFor = (changes, selected = rules) => {
  const root = mkdtempSync(join(tmpdir(), "lean-development-"));
  try {
    Object.entries({ ...baseline, ...changes }).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    return checkLeanDevelopment({ root, rules: selected });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/**
 * Each change leaves the one finding it names, which is also the test title.
 * @type {ReadonlyArray<readonly [Record<string, string>, string]>}
 */
const failing = [
  [
    package_({ lint: "eslint src" }),
    "package.json: lint: eslint has no --cache (eslint-cache)",
  ],
  [
    package_({ typecheck: typecheck.replace("--incremental ", "") }),
    "package.json: typecheck: tsc has no --incremental (tsc-incremental)",
  ],
  [
    package_({ typecheck: "tsc --noEmit --incremental" }),
    "package.json: typecheck: tsc has no --tsBuildInfoFile (tsc-incremental)",
  ],
  [
    package_({ test: "vitest run --maxWorkers=8" }),
    "package.json: test: --maxWorkers=8 is above the cap of 2 (vitest-workers)",
  ],
  [
    package_({ test: "vitest run --maxWorkers=50%" }),
    "package.json: test: --maxWorkers=50% is above the cap of 2 (vitest-workers)",
  ],
  [
    package_({ test: "vitest run" }),
    "package.json: test: needs --maxWorkers=N (vitest-workers)",
  ],
  [
    { [ci]: workflow("pnpm exec vitest run --maxWorkers=75%") },
    `${ci}: Unit tests: --maxWorkers=75% is above the cap of 2 (vitest-workers)`,
  ],
  [
    { [ci]: workflow("pnpm exec vitest run src") },
    `${ci}: Unit tests: needs --maxWorkers=N (vitest-workers)`,
  ],
  [
    package_({ ["test:tooling"]: "node --test --test-concurrency=4 scripts" }),
    "package.json: test:tooling: --test-concurrency=4 is above the cap of 2 (node-test-concurrency)",
  ],
  [
    package_({ ["test:tooling"]: "node --test scripts" }),
    "package.json: test:tooling: needs --test-concurrency=N (node-test-concurrency)",
  ],
  [
    package_({ test: "vitest --maxWorkers=2 --watch" }),
    "package.json: test: --watch keeps a process running; a gated script must exit (no-watch)",
  ],
  [
    {
      [nodePackage]: JSON.stringify({
        scripts: { lint: 'NODE_OPTIONS="--trace-warnings" eslint . --cache' },
      }),
    },
    `${nodePackage}: lint: NODE_OPTIONS sets no --max-old-space-size (heap-cap)`,
  ],
  [
    {
      [ci]: `${workflow("pnpm test")}env:\n  NODE_OPTIONS: --max-old-space-size=8192\n`,
    },
    `${ci}: workflow: --max-old-space-size=8192 is above 4096 MiB (heap-cap)`,
  ],
  [
    { [ci]: "jobs:\n  test:\n    steps:\n      - run: pnpm test\n" },
    `${ci}: (file): does not run scripts/quality/change-scope.mjs (change-scope)`,
  ],
  [
    { ["pnpm-workspace.yaml"]: "packages:\n  - services/node\n" },
    "pnpm-workspace.yaml: (file): does not keep packageImportMethod: clone-or-copy (shared-store)",
  ],
  [
    { ["turbo.json"]: '{\n  "concurrency": "10"\n}\n' },
    'turbo.json: (file): does not cap Turborepo at "concurrency": "2" (turbo-concurrency)',
  ],
];

failing.forEach(([changes, finding]) => {
  void test(`fails with ${finding}`, () => {
    assert.deepEqual(findingsFor(changes), [finding]);
  });
});

/** @type {ReadonlyArray<readonly [string, Record<string, string>]>} Changes that keep every default. */
const passing = [
  [
    "a tsc build that emits needs no cache",
    package_({ build: "tsc --project tsconfig.build.json" }),
  ],
  [
    "a flag may be a continued line of its command",
    { [ci]: workflow("vitest run \\\n  --maxWorkers=2") },
  ],
  ["a script that no gate runs may watch", package_({ dev: "tsc --watch" })],
  ["the repository has every default in place", {}],
];

passing.forEach(([title, changes]) => {
  void test(title, () => {
    assert.deepEqual(findingsFor(changes), []);
  });
});

void test("a flag in another command does not excuse the tool", () => {
  assert.deepEqual(
    findingsFor(package_({ lint: "eslint src && echo --cache" })),
    ["package.json: lint: eslint has no --cache (eslint-cache)"],
  );
});

/** The rules with one exception row on the rule `id`. @param {string} id @param {string} reason */
const withException = (id, reason) =>
  rules.map((rule) =>
    rule.id === id
      ? { ...rule, exceptions: [{ file: rootPackage, reason, script: "test" }] }
      : rule,
  );

void test("a listed exception passes", () => {
  const excepted = withException("vitest-workers", "one worker too few");
  assert.deepEqual(findingsFor(package_({ test: "vitest run" }), excepted), []);
});

void test("an exception without a reason fails", () => {
  assert.deepEqual(
    findingsFor(
      package_({ test: "vitest run" }),
      withException("vitest-workers", " "),
    ),
    ["package.json: test: exception has no reason (vitest-workers)"],
  );
});

void test("an exception that excuses nothing fails", () => {
  assert.deepEqual(findingsFor({}, withException("vitest-workers", "stale")), [
    "package.json: test: stale exception: it excuses nothing (vitest-workers)",
  ]);
});

void test("the repository holds every default", () => {
  assert.deepEqual(checkLeanDevelopment({ root: repositoryRoot }), []);
});
