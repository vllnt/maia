import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { matchesRootInput, readRootInputs } from "./change-scope.mjs";

/**
 * Some package tests read files that belong to another package or to the
 * repository root. Turborepo hashes them, and change-scope selects the
 * reading package, when turbo.json declares them as that task's
 * `$TURBO_ROOT$` inputs; these checks keep the declarations complete.
 */

const rootInputs = readRootInputs(
  JSON.parse(readFileSync(join(repositoryRoot, "turbo.json"), "utf8")),
);

/** @param {string} path */
const source = (path) => readFileSync(join(repositoryRoot, path), "utf8");

/** @param {string} packageName @param {string} path */
const assertDeclared = (packageName, path) => {
  assert.ok(
    rootInputs.some(
      (input) =>
        input.packageName === packageName && matchesRootInput(path, input.glob),
    ),
    `${packageName} reads ${path}; declare it as a $TURBO_ROOT$ input of that task in turbo.json`,
  );
};

/**
 * Repository-relative paths a test reads through `../` URLs or paths.
 * @param {string} testPath
 */
const relativeReads = (testPath) =>
  [...source(testPath).matchAll(/["'`]((?:\.\.\/)+[^"'`$]+)["'`]/gu)].map(
    (match) =>
      relative(
        repositoryRoot,
        join(repositoryRoot, posix.dirname(testPath), match[1] ?? ""),
      ),
  );

void test("declares the repository files the Desktop foundation test reads", () => {
  const reads = [
    ...source("apps/desktop/scripts/foundation.test.mjs").matchAll(
      /(?:readRepositorySource|dependenciesFor)\(\s*"([^"]+)"/gu,
    ),
  ].map((match) => match[1] ?? "");
  assert.ok(reads.length > 5);
  reads
    .filter((path) => !path.startsWith("apps/desktop/"))
    .forEach((path) => {
      assertDeclared("@maiaos/desktop", path);
    });
});

void test("declares the CLI guidance the protocol voice test reads", () => {
  const reads = relativeReads(
    "packages/protocol/src/voice/orchestrator-tool.test.ts",
  ).filter((path) => path.startsWith("apps/"));
  assert.ok(reads.length > 0);
  reads.forEach((path) => {
    assertDeclared("@maiaos/protocol", path);
  });
});

void test("declares the skill fixtures the CLI pack test reads", () => {
  const reads = relativeReads("apps/cli/src/bin/pack-contents.test.ts").filter(
    (path) => path.startsWith("scripts/"),
  );
  assert.ok(reads.length > 0);
  reads.forEach((path) => {
    assertDeclared("@maiaos/cli", `${path}/maia-cli/SKILL.md`);
  });
});
