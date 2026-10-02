import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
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
    "packages/protocol/src/voice/orchestrator.test.ts",
  ).filter((path) => path.startsWith("apps/"));
  assert.ok(reads.length > 0);
  reads.forEach((path) => {
    assertDeclared("@maiaos/protocol", path);
  });
});

void test("declares the worker Skill the Node test reads", () => {
  const reads = relativeReads("services/node/src/worker-skill/skill.test.ts");
  assert.ok(reads.length > 0);
  reads.forEach((path) => {
    assertDeclared("@maiaos/node", path);
  });
});

void test("declares the skill fixtures the CLI pack test reads", () => {
  const reads = relativeReads("apps/cli/src/bin/maia.test.ts").filter((path) =>
    path.startsWith("scripts/"),
  );
  assert.ok(reads.length > 0);
  reads.forEach((path) => {
    assertDeclared("@maiaos/cli", `${path}/maia-cli/SKILL.md`);
  });
});

const preloadFiles = [
  "scripts/lib/git-fixture-environment.mjs",
  "scripts/lib/test-environment.mjs",
];

/** @typedef {{ name: string; scripts?: Record<string, string> }} Manifest */

/** @param {string} path @returns {Manifest} */
const readManifest = (path) => {
  /** @type {unknown} */
  const parsed = JSON.parse(source(path));
  return /** @type {Manifest} */ (parsed);
};

/** Workspace manifests whose scripts preload the shared test environment. */
const preloadingManifests = () =>
  ["apps", "packages", "services"].flatMap((group) =>
    readdirSync(join(repositoryRoot, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${group}/${entry.name}/package.json`)
      .filter((path) => existsSync(join(repositoryRoot, path)))
      .map((path) => readManifest(path))
      .filter(({ scripts = {} }) =>
        Object.values(scripts).some((script) =>
          script.includes("scripts/lib/test-environment.mjs"),
        ),
      ),
  );

void test("declares the shared test environment for every package test that preloads it", () => {
  const preloading = preloadingManifests();
  assert.ok(preloading.length >= 7, String(preloading.length));
  preloading.forEach(({ name }) => {
    preloadFiles.forEach((path) => {
      assert.ok(
        rootInputs.some(
          (input) =>
            (input.packageName === name || input.packageName === undefined) &&
            matchesRootInput(path, input.glob),
        ),
        `${name} preloads ${path}; declare it as a $TURBO_ROOT$ input of its test task`,
      );
    });
  });
});
