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

import { repositoryRoot } from "../dev/environment.mjs";

import {
  eslintRuns,
  isLintedInCi,
  lintRunsCover,
  owningPackageDirectory,
  packageLintScripts,
  unbuiltDependencies,
} from "./lint-coverage.mjs";

void test("reads each ESLint command's targets and ignore patterns", () => {
  assert.deepEqual(eslintRuns("eslint src scripts --max-warnings 0"), [
    { ignores: [], targets: ["src", "scripts"] },
  ]);
  assert.deepEqual(
    eslintRuns(
      "pnpm lint:policy && eslint scripts --max-warnings 0 && turbo run lint",
    ),
    [{ ignores: [], targets: ["scripts"] }],
  );
  assert.deepEqual(eslintRuns("node_modules/.bin/eslint --fix"), [
    { ignores: [], targets: ["."] },
  ]);
  assert.deepEqual(eslintRuns("tsc --noEmit"), []);
  assert.deepEqual(
    eslintRuns(
      "eslint --max-warnings 0 -c eslint.config.mjs ./src/ 'lib/**/*.ts' --ignore-pattern 'src/gen/**' --ignore-pattern=\"*.d.ts\"",
    ),
    [{ ignores: ["src/gen/**", "*.d.ts"], targets: ["src", "lib/**/*.ts"] }],
  );
});

void test("lints a path some command targets and does not ignore", () => {
  const runs = eslintRuns(
    "eslint src --ignore-pattern '**/*.test.*' && eslint 'src/**/*.test.*' 'scripts/*.mjs'",
  );
  /** @type {ReadonlyArray<readonly [string, boolean]>} */
  const cases = [
    ["src/a.ts", true],
    ["src/a.test.ts", true],
    ["src/deep/b.test.ts", true],
    ["scripts/build.mjs", true],
    ["scripts/nested/build.mjs", false],
    ["scripts/build.ts", false],
    ["vitest.config.mjs", false],
  ];
  cases.forEach(([path, linted]) => {
    assert.equal(lintRunsCover(runs, path), linted, path);
  });
});

void test("lints a staged file exactly when CI lints it", () => {
  const readLintScript = packageLintScripts(repositoryRoot);
  /** @type {ReadonlyArray<readonly [string, boolean]>} */
  const cases = [
    ["scripts/hooks/pre-commit.mjs", true],
    ["services/node/src/index.ts", true],
    ["services/node/scripts/build.mjs", true],
    ["services/node/src/index.test.ts", true],
    ["apps/cli/src/bin/maia.ts", true],
    ["apps/client/app.config.ts", true],
    ["packages/protocol/src/index.ts", true],
    ["packages/agent/scripts/build-managed-worker.mjs", true],
    ["packages/protocol/vitest.config.mjs", false],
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

/** @param {string} root @param {string} name @param {Readonly<Record<string, string>>} dependencies */
const workspacePackage = (root, name, dependencies) => {
  const directory = join(root, name);
  mkdirSync(join(directory, "node_modules"), { recursive: true });
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ dependencies, name }),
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
