import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { runCommand } from "../lib/process.mjs";

import {
  eslintRuns,
  isLintedInCi,
  lintRunsCover,
  owningPackageDirectory,
  packageLintScripts,
  unbuiltDependencies,
} from "./lint-coverage.mjs";

void test("reads each ESLint command's targets and ignore pattern", () => {
  assert.deepEqual(eslintRuns("eslint src scripts --max-warnings 0"), [
    { ignores: [], targets: ["src", "scripts"], unreadable: [] },
  ]);
  assert.deepEqual(
    eslintRuns(
      "pnpm lint:policy && eslint scripts --max-warnings 0 --cache && turbo run lint",
    ),
    [{ ignores: [], targets: ["scripts"], unreadable: [] }],
  );
  assert.deepEqual(
    eslintRuns(
      "NODE_OPTIONS=--max-old-space-size=4096 eslint --max-warnings 0",
    ),
    [{ ignores: [], targets: ["."], unreadable: [] }],
  );
  assert.deepEqual(
    eslintRuns(
      "eslint src --ignore-pattern '**/*.test.*' && eslint 'src/**/*.test.*'",
    ),
    [
      { ignores: ["**/*.test.*"], targets: ["src"], unreadable: [] },
      { ignores: [], targets: ["src/**/*.test.*"], unreadable: [] },
    ],
  );
});

void test("names a step outside the allow-list on every ESLint command", () => {
  assert.deepEqual(eslintRuns("tsc --noEmit"), [
    { ignores: [], targets: [], unreadable: ["tsc --noEmit"] },
  ]);
  assert.deepEqual(eslintRuns("cd scripts && eslint . --max-warnings 0"), [
    { ignores: [], targets: ["."], unreadable: ["cd scripts"] },
  ]);
  assert.deepEqual(
    eslintRuns("pnpm lint:other && eslint scripts --max-warnings 0"),
    [{ ignores: [], targets: ["scripts"], unreadable: ["pnpm lint:other"] }],
  );
});

/**
 * Every lint script a review showed ESLint or the shell reading differently
 * from a glob or shell emulation, or an ESLint option the allow-list lacks:
 * the allow-list rejects each.
 */
const outsideGrammar = [
  "eslint -v src",
  "eslint --version src",
  "eslint --help src",
  "eslint --stdin src",
  "eslint --print-config src",
  "eslint --stdin-filename src",
  "eslint --global src",
  "eslint src -o src/secret/bad.mjs",
  "eslint src --max-warnings 5",
  "eslint src --cache-strategy metadata",
  "eslint src --cache-location ../elsewhere",
  "echo eslint src",
  "true eslint src",
  "# eslint src",
  "env -C scripts eslint .",
  "cd scripts && eslint .",
  "FORCE=1 eslint src",
  "npx eslint src",
  "pnpm exec eslint src",
  "node_modules/.bin/eslint src",
  "eslint src; true",
  "eslint src | true",
  "eslint src || true",
  "if false; then eslint src; fi",
  "eslint src --max-warnings 0\ntrue",
  "exit 0\neslint src",
  "eslint 'scripts/*.test.mjs'",
  "eslint 'src/**/*.test.ts'",
  "eslint 'scripts/*.mjs'",
  "eslint '*.mjs'",
  "eslint 'src/?.ts' --no-error-on-unmatched-pattern",
  "eslint ./src",
  "eslint src/",
  "eslint src --ignore-pattern 'src/secret/**'",
  "eslint scripts --ignore-pattern scripts/ignored-probe.mjs",
  "eslint src --ignore-pattern '**/secret/'",
  "eslint src --ignore-pattern='**/secret/'",
  "eslint src --ignore-pattern '**/secret'",
  "eslint src --ignore-pattern 'src/s*/'",
  "eslint src --ignore-pattern 'src/s*'",
  "eslint src --ignore-pattern 'src/{secret,nested}/'",
  "eslint src --ignore-pattern 'src/[s]ecret/'",
  "eslint src --ignore-pattern 'src/secret/*'",
  "eslint src --ignore-pattern 'src/**/deep'",
  "eslint . --ignore-pattern '*.ts'",
  "eslint src --ignore-pattern '**/.*'",
  "eslint src --ignore-pattern 'src/*/bad.ts'",
  'eslint src "--ignore-pattern=src/secret/**"',
  "eslint src '--ignore-pattern=src/secret/**'",
  "eslint src '--ignore-pattern' 'src/secret/**'",
  'eslint src --ignore-pattern "**/*.test.*"',
  "eslint src --ignore-pattern '**/secret/' && eslint src/a.ts",
];

void test("covers nothing a script outside the allow-list names", () => {
  outsideGrammar.forEach((script) => {
    const runs = eslintRuns(`${script} --max-warnings 0`);
    assert.notDeepEqual(
      runs.flatMap(({ unreadable }) => unreadable),
      [],
      script,
    );
    assert.equal(lintRunsCover(runs.slice(0, 1), "src/secret/bad.ts"), false);
  });
});

/** Files ESLint 9 and the coverage check must agree on, dot names included. */
const differentialFiles = [
  ".dot.mjs",
  "other/o.mjs",
  "scripts/.s.test.mjs",
  "scripts/deep/t.test.mjs",
  "scripts/s.mjs",
  "src/.hidden/b.mjs",
  "src/.hidden/b.test.mjs",
  "src/.test.d/bad.mjs",
  "src/.test.mjs",
  "src/a.mjs",
  "src/a.test.mjs",
  "src/x.test.d/inner.mjs",
  "top.mjs",
];

const differentialScripts = [
  "eslint src scripts --ignore-pattern '**/*.test.*' --max-warnings 0 && eslint 'src/**/*.test.*' 'scripts/**/*.test.*' --max-warnings 0",
  "eslint . --max-warnings 0",
  "eslint src --ignore-pattern '**/*.test.*' --max-warnings 0",
  "eslint src top.mjs --max-warnings 0",
];

const eslintBin = join(
  repositoryRoot,
  "node_modules",
  "eslint",
  "bin",
  "eslint.js",
);

/** @param {string} root @param {string} script @returns {Array<string>} */
const eslintLintedFiles = (root, script) =>
  script.split("&&").flatMap((command) => {
    const shell = `${command.trim().replace(/^eslint\b/u, `"${process.execPath}" "${eslintBin}"`)} --format json`;
    const result = runCommand({
      arguments: ["-c", shell],
      command: "/bin/sh",
      cwd: root,
      timeoutMilliseconds: 60_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const report = /** @type {Array<{ filePath: string }>} */ (
      JSON.parse(result.stdout)
    );
    return report.map(({ filePath }) => relative(root, filePath));
  });

void test("agrees with ESLint 9 on the files each accepted script lints", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-lint-differential-"));
  try {
    writeFileSync(join(root, "eslint.config.mjs"), "export default [{}];\n");
    differentialFiles.forEach((path) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), "export {};\n");
    });
    differentialScripts.forEach((script) => {
      const linted = new Set(eslintLintedFiles(root, script));
      assert.deepEqual(
        differentialFiles.filter((path) => linted.has(path)),
        differentialFiles.filter((path) =>
          lintRunsCover(eslintRuns(script), path),
        ),
        script,
      );
    });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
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
