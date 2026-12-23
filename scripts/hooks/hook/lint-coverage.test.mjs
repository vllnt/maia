import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  eslintTargets,
  isLintedInCi,
  owningPackageDirectory,
  packageLintScripts,
  unbuiltDependencies,
} from "./lint-coverage.mjs";

void test("reads the directories a lint script passes to ESLint", () => {
  assert.deepEqual(eslintTargets("eslint src scripts --max-warnings 0"), [
    "src",
    "scripts",
  ]);
  assert.deepEqual(eslintTargets("eslint . --max-warnings 0"), ["."]);
  assert.deepEqual(
    eslintTargets(
      "pnpm lint:policy && eslint scripts --max-warnings 0 && turbo run lint",
    ),
    ["scripts"],
  );
  assert.deepEqual(eslintTargets("node_modules/.bin/eslint --fix"), ["."]);
  assert.deepEqual(eslintTargets("tsc --noEmit"), []);
  assert.deepEqual(
    eslintTargets(
      "eslint --max-warnings 0 -c eslint.config.mjs src/ 'lib/**/*.ts'",
    ),
    ["src", "lib"],
  );
  assert.deepEqual(eslintTargets('eslint "**/*.mjs" --cache'), ["."]);
});

void test("lints a staged file exactly when CI lints it", () => {
  const readLintScript = packageLintScripts(repositoryRoot);
  /** @type {ReadonlyArray<readonly [string, boolean]>} */
  const cases = [
    ["scripts/hooks/staged-files/pre-commit.mjs", true],
    ["services/node/src/index.ts", true],
    ["services/node/scripts/build.mjs", true],
    ["apps/cli/src/bin/maia.ts", true],
    ["apps/client/app.config.ts", true],
    ["packages/protocol/src/index.ts", true],
    ["packages/agent/scripts/build-managed-worker.mjs", false],
    ["apps/desktop/src/main.ts", false],
    ["eslint.config.mjs", false],
  ];
  cases.forEach(([path, linted]) => {
    assert.equal(
      isLintedInCi(repositoryRoot, path, readLintScript),
      linted,
      path,
    );
  });
});

void test("finds the package that owns a path", () => {
  assert.equal(
    owningPackageDirectory(repositoryRoot, "services/node/src/a/b.ts"),
    "services/node",
  );
  assert.equal(
    owningPackageDirectory(repositoryRoot, "scripts/hooks/x.mjs"),
    "",
  );
  assert.equal(owningPackageDirectory(repositoryRoot, "README.md"), "");
});

/** A package that builds, as every fixture package does unless a test rewrites its manifest. @param {string} root @param {string} name @param {Readonly<Record<string, string>>} dependencies */
const workspacePackage = (root, name, dependencies) => {
  const directory = join(root, name);
  mkdirSync(join(directory, "node_modules"), { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ dependencies, name, scripts: { build: "tsc" } }),
  );
  Object.keys(dependencies).forEach((dependency) => {
    symlinkSync(
      join(root, dependency),
      join(directory, "node_modules", dependency),
    );
  });
};

void test("lists the unbuilt workspace packages a package depends on", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-coverage-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  workspacePackage(root, "c", {});
  workspacePackage(root, "b", { c: "workspace:*" });
  workspacePackage(root, "a", { b: "workspace:^", effect: "3.0.0" });
  assert.deepEqual(unbuiltDependencies(root, "a"), ["b", "c"]);
  mkdirSync(join(root, "c", "dist"));
  assert.deepEqual(unbuiltDependencies(root, "a"), ["b"]);
  mkdirSync(join(root, "b", "dist"));
  assert.deepEqual(unbuiltDependencies(root, "a"), []);
});

void test("a workspace package with no build script never waits for one", (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-coverage-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  workspacePackage(root, "data", {});
  writeFileSync(
    join(root, "data", "package.json"),
    JSON.stringify({ name: "data", scripts: { test: "vitest run" } }),
  );
  workspacePackage(root, "a", { data: "workspace:*" });
  assert.deepEqual(unbuiltDependencies(root, "a"), []);
});
