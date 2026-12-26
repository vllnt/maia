import assert from "node:assert/strict";
import test from "node:test";

import { relatedTests } from "./related-tests.mjs";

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
  "services/node/src/built.ts": 'const d = "../../dist/x"; import "./m-1.js";',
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
