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

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  isLintedInCi,
  packageLintScripts,
} from "../../hooks/hook/lint-coverage.mjs";

import { checkExtensionFiles } from "./extension-files.mjs";

const folder = "extensions/maia/board";
const manifest = JSON.stringify({
  id: "maia.board",
  views: ["views/board.json"],
});

/** An import, a re-export or a bare side-effect import, at a line's start. */
const importLine = /^\s*(?:(?:import|export)\b[^;]*\bfrom\b|import\s*["'])/mu;

void test("the import check sees every form that loads a module", () => {
  [
    'import "./side.js";',
    "import './side.js';",
    'import type { Shape } from "./shape.js";',
    'export * from "./more.js";',
  ].forEach((line) => {
    assert.match(line, importLine);
  });
  assert.doesNotMatch("const imports = 1;", importLine);
});

void test("the rule is protocol's source file, which imports nothing, so it runs before a build", () => {
  const source = readFileSync(
    join(repositoryRoot, "packages/protocol/src/extension/findings.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    source,
    importLine,
    "findings.ts imports or re-exports a module; keep it import-free so the lint policy reads it from source",
  );
});

/** @param {Readonly<Record<string, string>>} tree @param {(root: string) => void} run */
const withTree = (tree, run) => {
  const root = mkdtempSync(join(tmpdir(), "maia-extension-files-"));
  try {
    Object.entries(tree).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    run(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("the check walks every extension and skips the package's own files and output", () => {
  withTree(
    {
      [`${folder}/extension.json`]: manifest,
      [`${folder}/extension.test.ts`]: "",
      [`${folder}/views/board.json`]: "{}",
      [`${folder}/views/board.test.ts`]: "",
      [`${folder}/views/stray.ts`]: "",
      "extensions/.turbo/log.txt": "",
      "extensions/coverage/lcov-report/index.js": "",
      "extensions/maia/broken/extension.json": "{",
      "extensions/maia/empty/views/board.json": "{}",
      "extensions/maia/loose.ts": "",
      "extensions/maia/nothing/extension.json": "null",
      "extensions/node_modules/dep/index.js": "",
      "extensions/package.json": "{}",
    },
    (root) => {
      assert.deepEqual(checkExtensionFiles(root), [
        `${folder}/views/stray.ts: is not declared; list it under "views" in ${folder}/extension.json, or remove it`,
        "extensions/maia/broken/extension.json: is not a JSON object; declare its id and views",
        "extensions/maia/empty/extension.json: is missing; add it with the extension's id and the views it declares",
        "extensions/maia/loose.ts: sits outside an extension; move it into extensions/maia/<name>/",
        "extensions/maia/nothing/extension.json: is not a JSON object; declare its id and views",
      ]);
    },
  );
});

void test("the check finds nothing in a tree with no extensions", () => {
  withTree({}, (root) => {
    assert.deepEqual(checkExtensionFiles(root), []);
  });
});

void test("the repository's extensions hold what they declare", () => {
  assert.deepEqual(checkExtensionFiles(repositoryRoot), []);
});

void test("the extensions package lints and tests every publisher's folder, not a list", () => {
  const readLintScript = packageLintScripts(repositoryRoot);
  const skipped = [
    "extensions/maia/board/views/board.test.ts",
    "extensions/example/demo/views/demo.test.ts",
  ].filter((path) => !isLintedInCi(repositoryRoot, path, readLintScript));
  assert.deepEqual(
    skipped,
    [],
    'the lint script skips these files; lint "." in extensions/package.json',
  );
  const manifest = /** @type {{ scripts: { test: string } }} */ (
    JSON.parse(
      readFileSync(join(repositoryRoot, "extensions/package.json"), "utf8"),
    )
  );
  assert.deepEqual(
    manifest.scripts.test
      .split(/\s+/u)
      .filter((word) => !word.startsWith("-") && word.endsWith('.test.ts"')),
    ['"*/*/**/*.test.ts"'],
    'the test script names folders; run node --test over "*/*/**/*.test.ts"',
  );
});
