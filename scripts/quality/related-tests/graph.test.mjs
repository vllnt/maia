import assert from "node:assert/strict";
import test from "node:test";

import { relatedTests } from "./graph.mjs";

/** Built output, spelled without a quoted path so this file names none itself. */
const builtOutput = ["..", "..", "dist"].join("/");

/**
 * The related tests of a change to `changed` in a repository of `files`.
 * @param {Readonly<Record<string, string>>} files @param {ReadonlyArray<string>} changed
 */
const related = (files, changed) =>
  relatedTests({
    changedPaths: changed,
    read: (path) => files[path] ?? "",
    trackedPaths: Object.keys(files),
  }).map(({ distance, path }) => `${String(distance)} ${path}`);

void test("a changed test, and the tests that import a changed module however far, relate nearest first", () => {
  const files = {
    "scripts/a.mjs": "export const a = 1;",
    "scripts/a.test.mjs": 'import { a } from "./a.mjs";',
    "scripts/b.mjs": 'import { a } from "./a.mjs";',
    "scripts/b.test.mjs": 'import { b } from "./b.mjs";',
    "scripts/c.test.mjs": "",
    "scripts/d.test.mjs": "",
  };
  assert.deepEqual(related(files, ["scripts/a.mjs", "scripts/d.test.mjs"]), [
    "0 scripts/d.test.mjs",
    "1 scripts/a.test.mjs",
    "2 scripts/b.test.mjs",
  ]);
});

void test("a TypeScript import of the emitted .js name reaches the .ts source", () => {
  const files = {
    "services/node/src/x.test.ts": 'import { y } from "./y.js";',
    "services/node/src/y.ts": "export const y = 1;",
  };
  assert.deepEqual(related(files, ["services/node/src/y.ts"]), [
    "1 services/node/src/x.test.ts",
  ]);
});

void test("a test that names a changed file, from the root or its own package, relates to it", () => {
  const files = {
    "apps/desktop/package.json": "{}",
    "apps/desktop/README.md": "",
    "apps/desktop/scripts/foundation.test.mjs": 'read("README.md");',
    "package.json": "{}",
    "packages/protocol/src/session-guard/contract.ts": "",
    "scripts/quality/contract.test.mjs":
      'read("packages/protocol/src/session-guard/contract.ts");',
  };
  assert.deepEqual(
    related(files, [
      "apps/desktop/README.md",
      "packages/protocol/src/session-guard/contract.ts",
    ]),
    [
      "1 apps/desktop/scripts/foundation.test.mjs",
      "1 scripts/quality/contract.test.mjs",
    ],
  );
});

void test("a module that names a changed folder reaches its own tests, not its importers' tests", () => {
  const files = {
    "packages/protocol/src/index.ts": "",
    "scripts/exports.mjs": 'join(root, "packages/protocol");',
    "scripts/exports.test.mjs": 'import { check } from "./exports.mjs";',
    // A test names folders to build its fixtures: that relates nothing.
    "scripts/fixture.test.mjs": 'mkdir("packages/protocol");',
    "scripts/user.mjs": 'import { check } from "./exports.mjs";',
    "scripts/user.test.mjs": 'import { use } from "./user.mjs";',
  };
  assert.deepEqual(related(files, ["packages/protocol/src/index.ts"]), [
    "2 scripts/exports.test.mjs",
  ]);
});

void test("a glob names the folder before its first wildcard", () => {
  const files = {
    ".github/workflows/ci.yml": "",
    "scripts/workflows.mjs": 'glob(".github/workflows/*.yml");',
    "scripts/workflows.test.mjs": 'import "./workflows.mjs";',
  };
  assert.deepEqual(related(files, [".github/workflows/ci.yml"]), [
    "2 scripts/workflows.test.mjs",
  ]);
});

void test("a test that runs built code, itself or through a module it imports, is marked for CI", () => {
  /** @type {Readonly<Record<string, string>>} */
  const files = {
    "services/node/src/a.integration.test.ts": 'import "./x.js";',
    "services/node/src/b.test.ts": 'import "./testing/built.js";',
    "services/node/src/c.test.ts": 'import "./x.js";',
    "services/node/src/testing/built.ts": `const bin = new URL("${builtOutput}/bin/", import.meta.url); import "../x.js";`,
    "services/node/src/x.ts": "",
  };
  assert.deepEqual(
    relatedTests({
      changedPaths: ["services/node/src/x.ts"],
      read: (path) => files[path] ?? "",
      trackedPaths: Object.keys(files),
    }).map(({ builtCode, path }) => `${String(builtCode)} ${path}`),
    [
      "true services/node/src/a.integration.test.ts",
      "false services/node/src/c.test.ts",
      "true services/node/src/b.test.ts",
    ],
  );
});

void test("a deleted module still relates the tests that import or name it", () => {
  const files = {
    "scripts/a.test.mjs": 'import { gone } from "./gone.mjs";',
    "scripts/b.test.mjs": 'read("scripts/gone.json");',
  };
  assert.deepEqual(related(files, ["scripts/gone.json", "scripts/gone.mjs"]), [
    "1 scripts/a.test.mjs",
    "1 scripts/b.test.mjs",
  ]);
});

void test("an import without an extension reaches a .tsx module or folder index", () => {
  const files = {
    "apps/web/src/field.test.tsx": 'import { Field } from "./field";',
    "apps/web/src/field.tsx": "",
    "apps/web/src/panel.test.tsx": 'import { Panel } from "./panel";',
    "apps/web/src/panel/index.tsx": "",
  };
  assert.deepEqual(
    related(files, ["apps/web/src/field.tsx", "apps/web/src/panel/index.tsx"]),
    ["1 apps/web/src/field.test.tsx", "1 apps/web/src/panel.test.tsx"],
  );
});

void test("trailing-slash and single-segment folder literals require an exact slash boundary, and an empty diff selects nothing", () => {
  const files = {
    "packages/protocol/src/index.ts": "",
    "scripts/one-segment.mjs": 'join(root, "packages");',
    "scripts/one-segment.test.mjs": 'import "./one-segment.mjs";',
    "scripts/trailing-slash.mjs": 'join(root, "packages/protocol/");',
    "scripts/trailing-slash.test.mjs": 'import "./trailing-slash.mjs";',
  };
  assert.deepEqual(related(files, []), []);
  assert.deepEqual(related(files, ["packages/protocol/src/index.ts"]), []);
  assert.deepEqual(related(files, ["packages/protocol//index.ts"]), [
    "2 scripts/trailing-slash.test.mjs",
  ]);
});

const hundredFifteenModules = Array.from(
  { length: 115 },
  (_, index) => `services/node/src/m-${String(index)}.ts`,
);

/** @type {Readonly<Record<string, string>>} */
const indexedSelectionFixture = {
  ...Object.fromEntries(hundredFifteenModules.map((path) => [path, ""])),
  "scripts/fixture.test.mjs":
    'mkdir("packages/protocol"); glob(".github/workflows/*.yml");',
  "scripts/folder.mjs": 'join(root, "packages/protocol");',
  "scripts/folder.test.mjs": 'import "./folder.mjs";',
  "scripts/glob.mjs": 'glob(".github/workflows/{ci,publish}.yml");',
  "scripts/glob.test.mjs": 'import "./glob.mjs";',
  "scripts/gone.test.mjs": 'read("scripts/gone.json");',
  "services/node/src/a.integration.test.ts": 'import "./m-0.js";',
  "services/node/src/built.test.ts": 'import "./built.js";',
  "services/node/src/built.ts": `const d = "${builtOutput}/x"; import "./m-1.js";`,
  "services/node/src/direct.test.ts": "",
  "services/node/src/unit.test.ts": 'import "./m-114.js";',
};

void test("orders selections, distances and builtCode across a 120-path diff of edits, deletions, globs, folders and fixtures", () => {
  const changedPaths = [
    ...hundredFifteenModules,
    ".github/workflows/ci.yml",
    "docs/index.mdx",
    "packages/protocol/src/a.ts",
    "scripts/gone.json",
    "services/node/src/direct.test.ts",
  ];
  assert.equal(new Set(changedPaths).size, 120);
  const selected = relatedTests({
    changedPaths,
    read: (path) => indexedSelectionFixture[path] ?? "",
    trackedPaths: Object.keys(indexedSelectionFixture),
  }).map(
    ({ builtCode, distance, path }) =>
      `${String(distance)} ${String(builtCode)} ${path}`,
  );
  assert.deepEqual(selected, [
    "0 false services/node/src/direct.test.ts",
    "1 false scripts/gone.test.mjs",
    "1 true services/node/src/a.integration.test.ts",
    "1 false services/node/src/unit.test.ts",
    "2 false scripts/folder.test.mjs",
    "2 false scripts/glob.test.mjs",
    "2 true services/node/src/built.test.ts",
  ]);
});
