import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { checkPathReferences } from "../../quality/path-references.mjs";

import {
  applyRestructure,
  restructure,
  textReader,
  trackedFiles,
} from "./move.mjs";

/** @param {Readonly<Record<string, string>>} tree */
const fixtureRepository = (tree) => {
  const root = mkdtempSync(join(tmpdir(), "restructure-"));
  initializeFixtureRepository(root);
  Object.entries(tree).forEach(([file, text]) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  });
  runIsolatedGit({ arguments: ["add", "-A"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "-m", "fixture"],
    cwd: root,
  });
  return root;
};

const entries = [
  { from: "services/node/src/pairing", to: "services/node/src/nodes/pairing" },
  {
    from: "services/node/src/pairing/pairing-store.ts",
    to: "services/node/src/nodes/pairing/records.ts",
  },
];

const fixture = {
  ".github/workflows/ci.yml": "paths: ['services/node/src/pairing/**']\n",
  "CHANGELOG.md": "- Moved services/node/src/pairing/store.ts.\n",
  "scripts/quality/dependency-graph.baseline.json":
    '["services/node/src/pairing/pairing-store.ts"]\n',
  "services/node/package.json":
    '{ "scripts": { "pair": "vitest run src/pairing" } }\n',
  "services/node/src/pairing/pairing-store.ts":
    'export const store = "store";\n',
  "services/node/src/pairing/store.ts":
    'export { store } from "./pairing-store.js";\n',
  "services/node/src/session/run.ts":
    'import { store } from "../pairing/store.js";\nexport const run = store;\n',
};

/**
 * Applies the plan to a fixture repository, then hands its root and a reader
 * to `check`.
 * @param {(root: string, read: (file: string) => string) => void} check
 */
const afterMove = (check) => {
  const root = fixtureRepository(fixture);
  try {
    const result = restructure({
      entries,
      files: trackedFiles(root),
      read: textReader(root),
    });
    assert.deepEqual([...result.errors, ...result.unresolved], []);
    applyRestructure(root, result);
    check(root, (file) => readFileSync(join(root, file), "utf8"));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a move rewrites imports, configuration and baselines, and keeps the changelog", () => {
  afterMove((_root, read) => {
    assert.equal(
      read("services/node/src/nodes/pairing/store.ts"),
      'export { store } from "./records.js";\n',
    );
    assert.equal(
      read("services/node/src/session/run.ts"),
      'import { store } from "../nodes/pairing/store.js";\nexport const run = store;\n',
    );
    assert.equal(
      read("services/node/package.json"),
      '{ "scripts": { "pair": "vitest run src/nodes/pairing" } }\n',
    );
    assert.equal(
      read(".github/workflows/ci.yml"),
      "paths: ['services/node/src/nodes/pairing/**']\n",
    );
    assert.equal(
      read("scripts/quality/dependency-graph.baseline.json"),
      '["services/node/src/nodes/pairing/records.ts"]\n',
    );
    assert.equal(read("CHANGELOG.md"), fixture["CHANGELOG.md"]);
  });
});

void test("a move stages renames, removes the emptied folder and leaves every path reference valid", () => {
  afterMove((root, read) => {
    assert.ok(!existsSync(join(root, "services/node/src/pairing")));
    assert.match(
      runIsolatedGit({ arguments: ["status", "--porcelain", "-M"], cwd: root }),
      /^R {2}services\/node\/src\/pairing\/pairing-store\.ts -> services\/node\/src\/nodes\/pairing\/records\.ts$/mu,
    );
    assert.deepEqual(
      checkPathReferences({ files: trackedFiles(root), read }),
      [],
    );
  });
});

void test("a conflicting plan writes nothing", () => {
  const root = fixtureRepository({
    "services/node/src/a.ts": "",
    "services/node/src/b.ts": "",
  });
  try {
    const result = restructure({
      entries: [
        { from: "services/node/src/a.ts", to: "services/node/src/b.ts" },
      ],
      files: trackedFiles(root),
      read: textReader(root),
    });
    assert.deepEqual(result.errors, [
      "services/node/src/a.ts would overwrite services/node/src/b.ts, which stays",
    ]);
    assert.equal(result.edits.size, 0);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
