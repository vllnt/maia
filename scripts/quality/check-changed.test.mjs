import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";

import { scopeForPaths } from "./change-scope.mjs";
import {
  isFormatCheckedPath,
  parseGateArguments,
  planChange,
  planGate,
} from "./check-changed.mjs";

const environment = { ["MAIA_HOME"]: "/tmp/maia-check-home" };

/** @param {import("./change-scope.mjs").ChangeScope} scope */
const plan = (scope) =>
  planGate({
    base: "origin/main",
    changedPaths: ["README.md", "turbo.json", "deleted/file.ts"],
    environment,
    root: repositoryRoot,
    scope,
  });

void test("documentation changes run the format and policy checks", () => {
  const steps = plan({ kind: "none", reason: "docs" });
  assert.deepEqual(
    steps.map(({ name }) => name),
    [
      "format (2 changed file(s))",
      "lint policy",
      "documentation policy",
      "documentation contract",
      "registry parity",
      "cli grammar",
      "environment variables",
      "add harness",
      "growth budget",
    ],
  );
  assert.deepEqual(steps[0]?.arguments.slice(-2), ["README.md", "turbo.json"]);
  assert.deepEqual(steps.at(-1)?.arguments.slice(-2), [
    "--base",
    "origin/main",
  ]);
});

void test("the format check covers MDX pages but not the lockfile", () => {
  assert.equal(isFormatCheckedPath("docs/contributing/effect.mdx"), true);
  assert.equal(isFormatCheckedPath("docs/nav.json"), true);
  assert.equal(isFormatCheckedPath("pnpm-lock.yaml"), false);
});

void test("a change under docs/ selects no package and runs the documentation contract", () => {
  const changedPaths = ["docs/index.mdx", "docs/nav.json"];
  const scope = scopeForPaths(repositoryRoot, changedPaths);
  assert.equal(scope.kind, "none");
  const names = planGate({
    base: "origin/main",
    changedPaths,
    environment,
    root: repositoryRoot,
    scope,
  }).map((step) => step.name);
  assert.ok(names.includes("documentation contract"));
  assert.ok(!names.some((name) => name.startsWith("packages")));
});

void test("package changes add tooling tests and scoped Turborepo tasks", () => {
  const steps = plan({
    kind: "packages",
    names: ["@maiaos/cli", "@maiaos/node"],
    reason: "cli",
  });
  const packages = steps.at(-2);
  assert.deepEqual(steps.map(({ name }) => name).slice(8), [
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "growth budget",
  ]);
  assert.deepEqual(packages?.arguments.slice(-2), [
    "--filter=@maiaos/cli",
    "--filter=@maiaos/node",
  ]);
  assert.equal(packages?.environment, environment);
  assert.ok(
    !packages?.arguments.some((argument) =>
      argument.startsWith("--concurrency"),
    ),
  );
});

void test("a change to scripts no package reaches runs the tooling checks and no package task", () => {
  const steps = plan({ kind: "tooling", reason: "scripts" });
  assert.deepEqual(
    steps.map(({ name }) => name),
    [
      "format (2 changed file(s))",
      "lint policy",
      "documentation policy",
      "documentation contract",
      "registry parity",
      "cli grammar",
      "environment variables",
      "add harness",
      "tooling lint",
      "tooling typecheck",
      "tooling tests",
      "growth budget",
    ],
  );
});

void test("a script a package reaches adds the tooling checks to its packages", () => {
  const steps = plan({
    kind: "packages",
    names: ["@maiaos/cli"],
    reason: "scripts",
    tooling: true,
  });
  assert.deepEqual(steps.map(({ name }) => name).slice(8), [
    "tooling lint",
    "tooling typecheck",
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "growth budget",
  ]);
  assert.deepEqual(steps.at(-2)?.arguments.slice(-1), ["--filter=@maiaos/cli"]);
});

void test("a quality script and a Markdown file plan the tooling checks and no package step", () => {
  const changedPaths = [
    "scripts/quality/documentation-policy.mjs",
    "docs/contributing/development.mdx",
  ];
  const scope = scopeForPaths(repositoryRoot, changedPaths);
  assert.equal(scope.kind, "tooling");
  const names = planGate({
    base: "origin/main",
    changedPaths,
    environment,
    root: repositoryRoot,
    scope,
  }).map((step) => step.name);
  assert.ok(names.includes("tooling tests"));
  assert.ok(!names.some((name) => name.startsWith("packages")));
});

void test("a script a package task preloads still plans its packages", () => {
  const changedPaths = ["scripts/lib/test-environment.mjs"];
  const scope = scopeForPaths(repositoryRoot, changedPaths);
  assert.equal(scope.kind, "packages");
  assert.ok(
    scope.kind === "packages" &&
      scope.tooling === true &&
      ["@maiaos/cli", "@maiaos/node", "@maiaos/sdk"].every((name) =>
        scope.names.includes(name),
      ),
  );
  const names = planGate({
    base: "origin/main",
    changedPaths,
    environment,
    root: repositoryRoot,
    scope,
  }).map((step) => step.name);
  assert.ok(names.includes("packages: lint, typecheck, build, test"));
});

void test("MAIA_GATE_CONCURRENCY caps the Turborepo tasks", () => {
  const steps = planGate({
    base: "origin/main",
    changedPaths: [],
    environment: { ...environment, ["MAIA_GATE_CONCURRENCY"]: "2" },
    root: repositoryRoot,
    scope: { kind: "all", reason: "turbo.json" },
  });
  const turbo = steps.at(-2)?.arguments ?? [];
  assert.ok(turbo.includes("--concurrency=2"));
});

void test("root changes run every check without package filters", () => {
  const steps = plan({ kind: "all", reason: "turbo.json" });
  assert.deepEqual(steps[0]?.arguments, ["format:check"]);
  assert.deepEqual(steps.map(({ name }) => name).slice(8), [
    "tooling lint",
    "tooling typecheck",
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "growth budget",
  ]);
  assert.equal(
    steps.at(-2)?.arguments.some((argument) => argument.startsWith("--filter")),
    false,
  );
});

void test("parses the base, since and dry-run options", () => {
  assert.deepEqual(parseGateArguments([]), { dryRun: false });
  assert.deepEqual(parseGateArguments(["--base", "main", "--dry-run"]), {
    base: "main",
    dryRun: true,
  });
  assert.deepEqual(
    parseGateArguments(["--dry-run", "--since", "abc123", "--base", "main"]),
    { base: "main", dryRun: true, since: "abc123" },
  );
  [
    ["--base"],
    ["--fast"],
    ["--base", "a", "b"],
    ["--since", "--dry-run"],
  ].forEach((arguments_) => {
    assert.throws(() => parseGateArguments(arguments_), /Usage/u);
  });
});

void test("checks what changed since a commit but measures growth from the base", () => {
  const since = "refs/maia/no-such-commit";
  const { from, scope, steps } = planChange({
    base: "origin/main",
    environment,
    root: repositoryRoot,
    since,
  });
  assert.equal(from, since);
  assert.match(
    scope.reason,
    /^no merge base between refs\/maia\/no-such-commit /u,
  );
  assert.deepEqual(steps.at(-1)?.arguments.slice(-2), [
    "--base",
    "origin/main",
  ]);
});

/** A fake flock(1) that records its environment flag and lock path, then exits 7. */
const fakeFlock = () => {
  const directory = mkdtempSync(join(tmpdir(), "maia-gate-lock-"));
  const record = join(directory, "record");
  writeFileSync(
    join(directory, "flock"),
    `#!/bin/sh\nprintf '%s|%s' "$MAIA_GATE_LOCKED" "$1" > '${record}'\nexit 7\n`,
  );
  chmodSync(join(directory, "flock"), 0o755);
  return { directory, record };
};

/**
 * Runs the gate with the fake flock first on PATH.
 * @param {ReadonlyArray<string>} arguments_ @param {Readonly<NodeJS.ProcessEnv>} [extra]
 */
const runWithFakeFlock = (arguments_, extra = {}) => {
  const { directory, record } = fakeFlock();
  try {
    const { MAIA_GATE_LOCKED: _held, ...inherited } = process.env;
    const result = spawnSync(
      process.execPath,
      [
        join(repositoryRoot, "scripts/quality/check-changed.mjs"),
        ...arguments_,
      ],
      {
        cwd: repositoryRoot,
        env: {
          ...inherited,
          ...extra,
          ["PATH"]: `${directory}${delimiter}${process.env.PATH ?? ""}`,
          ["TMPDIR"]: directory,
        },
      },
    );
    return {
      directory,
      recorded: existsSync(record) ? readFileSync(record, "utf8") : undefined,
      status: result.status,
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

void test("a gate reruns under the host lock and exits with its code", () => {
  const { directory, recorded, status } = runWithFakeFlock(["--since", "HEAD"]);
  assert.equal(status, 7);
  assert.equal(recorded, `1|${join(directory, "maia-gate.lock")}`);
});

/** No host reaches this floor, so the real reading falls below it. */
const unreachableFloor = { ["MAIA_GATE_MIN_AVAILABLE_GB"]: "1000000000" };

void test("a gate below the memory floor refuses before its first check", () => {
  const result = spawnSync(
    process.execPath,
    [
      join(repositoryRoot, "scripts/quality/check-changed.mjs"),
      "--since",
      "HEAD",
    ],
    {
      cwd: repositoryRoot,
      encoding: "utf8",
      env: { ...process.env, ...unreachableFloor, ["MAIA_GATE_LOCKED"]: "1" },
    },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MAIA_GATE_MIN_AVAILABLE_GB=0 to override\.\n$/u);
  assert.doesNotMatch(result.stdout, /Fast gate|PASS|FAIL/u);
});

void test("the memory floor is checked under the host lock, not before it", () => {
  const { directory, recorded, status } = runWithFakeFlock(
    ["--since", "HEAD"],
    unreachableFloor,
  );
  assert.equal(status, 7);
  assert.equal(recorded, `1|${join(directory, "maia-gate.lock")}`);
});

void test("a dry run takes no host lock", () => {
  const { recorded, status } = runWithFakeFlock([
    "--dry-run",
    "--since",
    "HEAD",
  ]);
  assert.equal(status, 0);
  assert.equal(recorded, undefined);
});

void test("a dry run runs no check, so the memory floor does not refuse it", () => {
  const { status } = runWithFakeFlock(
    ["--dry-run", "--since", "HEAD"],
    unreachableFloor,
  );
  assert.equal(status, 0);
});
