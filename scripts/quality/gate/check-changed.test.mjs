import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import {
  compareSnapshots,
  failingRows,
  parseAcceptances,
} from "../../metrics/verdict/index.mjs";
import { localChangedPaths, scopeForPaths } from "../change-scope.mjs";
import { maximumToolingFiles } from "../gate-checks/related-tests.mjs";

import {
  ciOnlySuites,
  defaultBase,
  isFormatCheckedPath,
  isHeavyRun,
  ownChangedPaths,
  parseGateArguments,
  planChange,
  planGate,
  requiredQuickCoverage,
  runCommandLine,
  runGate,
  toolingTestConcurrency,
  toolingTestStep,
} from "./check-changed.mjs";
import { coveringStamp } from "./gate-stamp.mjs";

const environment = { ["MAIA_HOME"]: "/tmp/maia-check-home" };

/** @param {import("../change-scope.mjs").ChangeScope} scope */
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
      "cli qualification",
      "headless surface",
      "path references",
      "environment variables",
      "add harness",
      "test quarantine",
      "known test failures",
      "shrink-only baselines",
      "type escapes",
      "catalog lock",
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
    names: ["@maiaos/cli"],
    reason: "cli",
  });
  const packages = steps.at(-3);
  assert.deepEqual(steps.map(({ name }) => name).slice(16), [
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "exact metrics",
    "growth budget",
  ]);
  assert.deepEqual(packages?.arguments.slice(-1), ["--filter=@maiaos/cli"]);
  assert.equal(packages?.environment, environment);
  assert.ok(
    !packages?.arguments.some((argument) =>
      argument.startsWith("--concurrency"),
    ),
  );
});

void test("a suite over the CI-only size runs its related tests, and CI its whole suite", () => {
  assert.deepEqual(ciOnlySuites(repositoryRoot), ["@maiaos/node"]);
  const steps = plan({
    kind: "packages",
    names: ["@maiaos/cli", "@maiaos/node"],
    reason: "cli",
  });
  assert.deepEqual(steps.map(({ name }) => name).slice(16), [
    "tooling tests",
    "packages: lint, typecheck, build",
    "packages: test (@maiaos/node in CI, related tests here)",
    "related tests",
    "exact metrics",
    "growth budget",
  ]);
  const [built, tested] = steps.filter(({ turboRun }) => turboRun === true);
  assert.deepEqual(built?.arguments.slice(1, 4), [
    "lint",
    "typecheck",
    "build",
  ]);
  assert.deepEqual(built?.arguments.slice(-2), [
    "--filter=@maiaos/cli",
    "--filter=@maiaos/node",
  ]);
  assert.deepEqual(tested?.arguments.slice(1, 2), ["test"]);
  assert.deepEqual(tested?.arguments.slice(-1), ["--filter=@maiaos/cli"]);
});

void test("a change to the large suite's package alone runs no turbo test task", () => {
  const node = plan({
    kind: "packages",
    names: ["@maiaos/node"],
    reason: "node",
  });
  assert.deepEqual(node.map(({ name }) => name).slice(16, 19), [
    "tooling tests",
    "packages: lint, typecheck, build",
    "related tests",
  ]);
});

const threeFiles = ["README.md", "turbo.json", "scripts/quality/growth.mjs"];

/**
 * The names of the quick checks, by default for a change to three files.
 * @param {import("../change-scope.mjs").ChangeScope} scope @param {ReadonlyArray<string>} [changedPaths]
 */
const quick = (scope, changedPaths = threeFiles) =>
  planGate({
    base: "origin/main",
    changedPaths,
    environment,
    quick: true,
    root: repositoryRoot,
    scope,
  }).map(({ name }) => name);

void test("the quick checks never hand Prettier or ESLint an empty or too narrow file list", () => {
  /** @type {import("../change-scope.mjs").ChangeScope} */
  const everything = { kind: "all", reason: "no merge base" };
  // Git could not list the change, so Prettier checks the whole repository.
  assert.equal(quick(everything, [])[0], "format");
  // The lockfile is not formatted, so no format step runs with no file.
  assert.equal(quick(everything, ["pnpm-lock.yaml"])[0], "lint policy");
  // A rule change can fail any script, so ESLint reads every script.
  assert.ok(
    quick(everything, ["scripts/eslint/test-quality/index.mjs"]).includes(
      "tooling lint",
    ),
  );
  assert.ok(quick(everything, ["eslint.config.mjs"]).includes("tooling lint"));
});

void test("the quick checks build no package and run the related tests alone", () => {
  const policies = plan({ kind: "none", reason: "docs" }).map(
    ({ name }) => name,
  );
  // A root change formats its own files here; CI formats the repository.
  const format = "format (3 changed file(s))";
  assert.equal(plan({ kind: "all", reason: "turbo.json" })[0]?.name, "format");
  assert.deepEqual(
    quick({ kind: "packages", names: ["@maiaos/node"], reason: "node" }),
    [format, ...policies.slice(1, -1), "related tests", "growth budget"],
  );
  // ESLint reads the changed scripts here; CI lints them all.
  assert.deepEqual(quick({ kind: "all", reason: "turbo.json" }), [
    format,
    ...policies.slice(1, -1),
    "tooling lint (1 changed file(s))",
    "tooling typecheck",
    "related tests",
    "growth budget",
  ]);
  // A documentation change runs them too: a test can read a README.
  assert.ok(quick({ kind: "none", reason: "docs" }).includes("related tests"));
});

/** The related tests' base, as the quick checks plan it. @param {string} [since] */
const relatedBase = (since) =>
  planGate({
    base: "origin/main",
    changedPaths: threeFiles,
    environment,
    quick: true,
    root: repositoryRoot,
    scope: { kind: "none", reason: "docs" },
    ...(since === undefined ? {} : { since }),
  })
    .find(({ name }) => name === "related tests")
    ?.arguments.slice(1);

void test("the related tests start from the commit the push checks since", () => {
  assert.deepEqual(relatedBase(), ["--base", "origin/main"]);
  assert.deepEqual(relatedBase("abc123"), [
    "--base",
    "origin/main",
    "--since",
    "abc123",
  ]);
});

void test("only a run that builds or tests takes the host lock and reads the memory floor", () => {
  assert.equal(isHeavyRun({ dryRun: false }), true);
  assert.equal(isHeavyRun({ dryRun: false, quick: true }), false);
  assert.equal(isHeavyRun({ dryRun: true }), false);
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
      "cli qualification",
      "headless surface",
      "path references",
      "environment variables",
      "add harness",
      "test quarantine",
      "known test failures",
      "shrink-only baselines",
      "type escapes",
      "catalog lock",
      "tooling lint",
      "tooling typecheck",
      "tooling tests",
      "exact metrics",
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
  assert.deepEqual(steps.map(({ name }) => name).slice(16), [
    "tooling lint",
    "tooling typecheck",
    "tooling tests",
    "packages: lint, typecheck, build, test",
    "exact metrics",
    "growth budget",
  ]);
  assert.deepEqual(steps.at(-3)?.arguments.slice(-1), ["--filter=@maiaos/cli"]);
});

void test("a quality script and a Markdown file plan the tooling checks and no package step", () => {
  const changedPaths = [
    "scripts/quality/documentation/documentation-policy.mjs",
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
  assert.ok(names.includes("packages: lint, typecheck, build"));
});

void test("MAIA_GATE_CONCURRENCY caps the Turborepo tasks", () => {
  const steps = planGate({
    base: "origin/main",
    changedPaths: [],
    environment: { ...environment, ["MAIA_GATE_CONCURRENCY"]: "2" },
    root: repositoryRoot,
    scope: { kind: "all", reason: "turbo.json" },
  });
  const turbo = steps.filter(({ turboRun }) => turboRun === true);
  assert.equal(turbo.length, 2);
  assert.ok(
    turbo.every(({ arguments: run }) => run.includes("--concurrency=2")),
  );
});

void test("the tooling tests take concurrency 4 only under the host lock at a load under 8 (D-454)", () => {
  assert.equal(toolingTestConcurrency({ load: 3.5, locked: true }), 4);
  assert.equal(toolingTestConcurrency({ load: 7.99, locked: true }), 4);
  assert.equal(toolingTestConcurrency({ load: 3.5, locked: false }), 2);
  assert.equal(toolingTestConcurrency({ load: 8, locked: true }), 2);
  assert.equal(toolingTestConcurrency({ load: 21, locked: true }), 2);
});

/** The tooling tests step a gate plans and the one it runs as it starts. @param {Readonly<{ load: number; locked: boolean }>} host */
const toolingTestsAtStart = (host) => {
  /** @type {Array<Readonly<{ load: number; locked: boolean }>>} */
  const readings = [];
  const planned = planGate({
    base: "origin/main",
    changedPaths: ["scripts/quality/growth.mjs"],
    environment,
    root: repositoryRoot,
    scope: { kind: "tooling", reason: "scripts" },
    toolingTestConcurrency: () => {
      readings.push(host);
      return toolingTestConcurrency(host);
    },
  }).find((step) => step.name === "tooling tests");
  assert.ok(planned);
  assert.deepEqual(readings, [], "the host is read as the step starts");
  return { planned, started: planned.atStart?.() };
};

void test("under the lock at a low load the tooling tests run the test:tooling script at concurrency 4", () => {
  const { planned, started } = toolingTestsAtStart({ load: 1, locked: true });
  assert.deepEqual(planned.arguments, ["test:tooling"]);
  assert.deepEqual(started, {
    arguments: [
      "exec",
      "node",
      "--import",
      "./scripts/lib/test-environment.mjs",
      "--test",
      "--test-concurrency=4",
      "scripts/**/*.test.mjs",
    ],
    command: "pnpm",
    name: "tooling tests (concurrency 4)",
  });
});

void test("without the lock, or at load 8, the tooling tests run pnpm test:tooling as CI does", () => {
  [
    { load: 1, locked: false },
    { load: 8, locked: true },
  ].forEach((host) => {
    assert.deepEqual(toolingTestsAtStart(host).started, {
      arguments: ["test:tooling"],
      command: "pnpm",
      name: "tooling tests",
    });
  });
});

void test("the tooling tests step refuses a test:tooling script without the concurrency flag", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-tooling-script-"));
  try {
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ scripts: { ["test:tooling"]: "node --test scripts" } }),
    );
    assert.throws(
      () => toolingTestStep(root, 4),
      /test:tooling no longer passes --test-concurrency=2/u,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("root changes run every check without package filters", () => {
  const steps = plan({ kind: "all", reason: "turbo.json" });
  assert.deepEqual(steps[0]?.arguments, ["format:check"]);
  assert.deepEqual(steps.map(({ name }) => name).slice(16), [
    "tooling lint",
    "tooling typecheck",
    "tooling tests",
    "packages: lint, typecheck, build",
    "packages: test (@maiaos/node in CI, related tests here)",
    "related tests",
    "exact metrics",
    "growth budget",
  ]);
  const [built, tested] = steps.filter(({ turboRun }) => turboRun === true);
  assert.equal(
    built?.arguments.some((argument) => argument.startsWith("--filter")),
    false,
  );
  assert.deepEqual(
    tested?.arguments.filter((argument) => argument.startsWith("--filter")),
    ["--filter=!@maiaos/node"],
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
  assert.deepEqual(parseGateArguments(["--quick", "--since", "abc123"]), {
    dryRun: false,
    quick: true,
    since: "abc123",
  });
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

/** @param {string} root @param {ReadonlyArray<string>} arguments_ */
const git = (root, arguments_) =>
  runIsolatedGit({ arguments: arguments_, cwd: root }).trim();

/** @param {string} root @param {string} path @param {string} text */
const commitFile = (root, path, text) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
  git(root, ["add", path]);
  git(root, ["commit", "--quiet", "--message", `chore: write ${path}`]);
  return git(root, ["rev-parse", "HEAD"]);
};

/** The least workspace that Turborepo reads, so a fixture can plan. @param {string} root */
const writeWorkspace = (root) => {
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "fixture",
      packageManager: "pnpm@11.20.0",
      private: true,
    }),
  );
  writeFileSync(
    join(root, "pnpm-workspace.yaml"),
    "packages:\n  - packages/*\n",
  );
  writeFileSync(join(root, "turbo.json"), JSON.stringify({ tasks: {} }));
};

/**
 * A branch after its first push: it merged the base branch, which had gained
 * two files, then changed one file of its own.
 * @param {(repository: { pushed: string; root: string }) => void} use
 */
const withMergedBase = (use) => {
  const root = mkdtempSync(join(tmpdir(), "maia-own-changes-"));
  try {
    initializeFixtureRepository(root);
    git(root, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    writeWorkspace(root);
    git(root, ["add", "."]);
    commitFile(root, "README.md", "start\n");
    git(root, ["switch", "--quiet", "--create", "work"]);
    const pushed = commitFile(root, "own/first.md", "first\n");
    git(root, ["switch", "--quiet", "main"]);
    commitFile(root, "theirs/one.md", "one\n");
    commitFile(root, "theirs/two.md", "two\n");
    git(root, ["switch", "--quiet", "work"]);
    git(root, ["merge", "--quiet", "--no-edit", "main"]);
    commitFile(root, "own/second.md", "second\n");
    use({ pushed, root });
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

/** The paths the hook lists for a push on top of `since`. @param {string} root @param {string} since */
const listedSince = (root, since) => {
  const changes = localChangedPaths(root, since);
  assert.ok("paths" in changes);
  return changes.paths;
};

void test("a push that carries a merge of the base lists the base's files, and its own files are told apart", () => {
  withMergedBase(({ pushed, root }) => {
    const listed = listedSince(root, pushed);
    assert.deepEqual(listed, [
      "own/second.md",
      "theirs/one.md",
      "theirs/two.md",
    ]);
    assert.deepEqual(ownChangedPaths(root, "main", listed), ["own/second.md"]);
  });
});

void test("the plan of a push that carries a merge of the base formats its own files and keeps the base's lint-rule change", () => {
  withMergedBase(({ pushed, root }) => {
    git(root, ["switch", "--quiet", "main"]);
    commitFile(root, "eslint.config.mjs", "export default [];\n");
    git(root, ["switch", "--quiet", "work"]);
    git(root, ["merge", "--quiet", "--no-edit", "main"]);
    const { scope, steps } = planChange({
      base: "main",
      environment,
      quick: true,
      root,
      since: pushed,
    });
    assert.equal(scope.kind, "all");
    assert.equal(steps[0]?.name, "format (1 changed file(s))");
    assert.equal(steps[0]?.arguments.at(-1), "own/second.md");
    assert.ok(steps.some((step) => step.name === "tooling lint"));
    assert.ok(steps.some((step) => step.name === "tooling typecheck"));
    assert.deepEqual(steps.at(-1)?.arguments.slice(-2), ["--base", "main"]);
  });
});

/**
 * Creates a merge conflict on `path` between `main` and `work`, then commits
 * the resolved contents on `work`.
 * @param {string} root @param {string} path
 */
const mergeWithConflict = (root, path) => {
  git(root, ["switch", "--quiet", "main"]);
  commitFile(root, path, "base version\n");
  commitFile(root, "eslint.config.mjs", "export default [];\n");
  git(root, ["switch", "--quiet", "work"]);
  commitFile(root, path, "branch version\n");
  assert.throws(
    () => git(root, ["merge", "--quiet", "--no-edit", "main"]),
    /CONFLICT|Command failed/u,
    "fixture creates a real merge conflict",
  );
  writeFileSync(join(root, path), "resolved version\n");
  git(root, ["add", path]);
  git(root, ["commit", "--quiet", "--no-edit"]);
};

void test("a post-merge push keeps merge-conflict edits and merged lint rules", () => {
  withMergedBase(({ pushed, root }) => {
    mergeWithConflict(root, "theirs/shared.md");
    const { scope, steps } = planChange({
      base: "main",
      environment,
      quick: true,
      root,
      since: pushed,
    });
    assert.equal(scope.kind, "all");
    assert.equal(steps[0]?.name, "format (2 changed file(s))");
    assert.deepEqual(steps[0]?.arguments.slice(-2), [
      "own/second.md",
      "theirs/shared.md",
    ]);
    assert.ok(steps.some((step) => step.name === "tooling lint"));
  });
});

void test("local main fallback with no origin/main never drops pushed paths", () => {
  withMergedBase(({ root }) => {
    git(root, ["switch", "--quiet", "main"]);
    const remoteTip = git(root, ["rev-parse", "HEAD"]);
    commitFile(root, "own/on-main.md", "direct push on main\n");
    const base = defaultBase(root);
    assert.equal(base, "main");
    assert.deepEqual(ownChangedPaths(root, base, ["own/on-main.md"]), [
      "own/on-main.md",
    ]);
    const { steps } = planChange({
      base,
      environment,
      quick: true,
      root,
      since: remoteTip,
    });
    assert.equal(steps[0]?.name, "format (1 changed file(s))");
    assert.equal(steps[0]?.arguments.at(-1), "own/on-main.md");
  });
});

/**
 * Commits `maximumToolingFiles + 1` tooling tests and returns the pushed SHA
 * plus the last test path that falls past the wider run's cap.
 * @param {string} root
 */
const commitCappedTests = (root) => {
  Array.from({ length: maximumToolingFiles + 1 }, (_, index) => {
    const name = `scripts/t${String(index).padStart(2, "0")}.test.mjs`;
    mkdirSync(join(root, name, ".."), { recursive: true });
    writeFileSync(join(root, name), "export {};\n");
  });
  git(root, ["add", "scripts"]);
  git(root, ["commit", "--quiet", "--message", "chore: add capped tests"]);
  return {
    last: `scripts/t${String(maximumToolingFiles).padStart(2, "0")}.test.mjs`,
    pushed: git(root, ["rev-parse", "HEAD"]),
  };
};

void test("a stamp misses when a narrower --since push selects a related test omitted by the wider cap", () => {
  withMergedBase(({ root }) => {
    const { last, pushed } = commitCappedTests(root);
    commitFile(root, last, "export const x = 1;\n");
    const exit = runGate({
      base: "main",
      dryRun: false,
      execute: () => 0,
      quick: true,
      root,
    });
    assert.equal(exit, 0);
    const sha = git(root, ["rev-parse", "HEAD"]);
    const required = requiredQuickCoverage({
      base: "main",
      root,
      since: pushed,
    });
    assert.deepEqual(required?.tests, [last]);
    assert.equal(
      coveringStamp({ base: pushed, required, root, sha }),
      undefined,
    );
  });
});

void test("a file the push changes on top of the merged base stays its own", () => {
  withMergedBase(({ pushed, root }) => {
    commitFile(root, "theirs/one.md", "changed here\n");
    writeFileSync(join(root, "own/untracked.md"), "new\n");
    assert.deepEqual(ownChangedPaths(root, "main", listedSince(root, pushed)), [
      "own/second.md",
      "theirs/one.md",
      "own/untracked.md",
    ]);
  });
});

void test("without a usable base every listed path stays", () => {
  withMergedBase(({ pushed, root }) => {
    const listed = listedSince(root, pushed);
    assert.deepEqual(
      ownChangedPaths(root, "refs/maia/no-such-base", listed),
      listed,
    );
  });
});

/** What a step runs, without its environment. @param {ReadonlyArray<import("./check-changed.mjs").GateStep>} steps */
const commands = (steps) =>
  steps.map(({ arguments: arguments_, command, name }) => ({
    arguments: arguments_,
    command,
    name,
  }));

/**
 * Runs the quick checks of the fixture's branch with a step runner that
 * returns `code`, then reads the stamp a first push of HEAD would look for.
 * @param {string} root @param {number} code
 */
const stampAfterQuick = (root, code) => {
  /** @type {Array<ReadonlyArray<unknown>>} */
  const planned = [];
  const exit = runGate({
    base: "main",
    dryRun: false,
    execute: (steps) => {
      planned.push(commands(steps));
      return code;
    },
    quick: true,
    root,
  });
  const sha = git(root, ["rev-parse", "HEAD"]);
  return { exit, planned, stamp: coveringStamp({ base: "main", root, sha }) };
};

void test("a quick pass on a clean tree stamps it and plans the checks it planned without a stamp", () => {
  withMergedBase(({ root }) => {
    const { exit, planned, stamp } = stampAfterQuick(root, 0);
    assert.equal(exit, 0);
    assert.equal(stamp?.tree, git(root, ["rev-parse", "HEAD^{tree}"]));
    assert.deepEqual(planned, [
      commands(
        planChange({ base: "main", environment, quick: true, root }).steps,
      ),
    ]);
  });
});

void test("a failing quick run, or one beside uncommitted work, leaves no stamp", () => {
  withMergedBase(({ root }) => {
    const failed = stampAfterQuick(root, 1);
    assert.deepEqual([failed.exit, failed.stamp], [1, undefined]);
    writeFileSync(join(root, "own/draft.md"), "draft\n");
    const dirty = stampAfterQuick(root, 0);
    assert.deepEqual([dirty.exit, dirty.stamp], [0, undefined]);
  });
});

/**
 * The quick plan of a push that merged 450 files of the base, which changed a
 * root file and a script. @param {ReadonlyArray<string>} ownPaths
 */
const quickAfterMerge = (ownPaths) =>
  planGate({
    base: "origin/main",
    changedPaths: [
      ...Array.from(
        { length: 450 },
        (_, index) => `docs/base-${String(index)}.md`,
      ),
      "scripts/quality/growth.mjs",
      "README.md",
    ],
    environment,
    ownPaths,
    quick: true,
    root: repositoryRoot,
    scope: { kind: "all", reason: "turbo.json" },
  });

void test("the quick checks format and lint the push's own files, not the merged base's", () => {
  const steps = quickAfterMerge([
    "README.md",
    "scripts/quality/gate/check-changed.mjs",
  ]);
  assert.equal(steps[0]?.name, "format (2 changed file(s))");
  assert.deepEqual(steps[0]?.arguments.slice(-2), [
    "README.md",
    "scripts/quality/gate/check-changed.mjs",
  ]);
  const lint = steps.find((step) => step.name.startsWith("tooling lint"));
  assert.equal(lint?.name, "tooling lint (1 changed file(s))");
  assert.equal(lint?.arguments[0], "scripts/quality/gate/check-changed.mjs");
});

void test("a push of a merged base alone formats and lints no file, and keeps the whole-repository checks", () => {
  const names = quickAfterMerge([]).map((step) => step.name);
  assert.equal(names[0], "lint policy");
  assert.ok(!names.some((name) => name.startsWith("tooling lint")));
  assert.ok(names.includes("tooling typecheck"));
  assert.equal(names.at(-1), "growth budget");
});

void test("a merged change to the lint rules still lints every script, uncached for rule code edits", () => {
  const configLint = planGate({
    base: "origin/main",
    changedPaths: ["eslint.config.mjs"],
    environment,
    ownPaths: [],
    quick: true,
    root: repositoryRoot,
    scope: { kind: "all", reason: "eslint.config.mjs" },
  }).find((step) => step.name === "tooling lint");
  assert.ok(configLint);
  assert.equal(configLint.arguments.includes("--cache"), true);
  const ruleLint = planGate({
    base: "origin/main",
    changedPaths: ["scripts/eslint/source-organization/plugin/plugin.mjs"],
    environment,
    ownPaths: [],
    quick: true,
    root: repositoryRoot,
    scope: { kind: "tooling", reason: "scripts/eslint" },
  }).find((step) => step.name === "tooling lint");
  assert.ok(ruleLint);
  assert.equal(
    ruleLint.arguments.includes("--cache"),
    false,
    "rule code edits bypass ESLint's cache so unchanged scripts re-run",
  );
});

/**
 * A fake flock(1) that records its environment flag, wait options and lock
 * path, then exits with `status`.
 * @param {number} status
 */
const fakeFlock = (status) => {
  const directory = mkdtempSync(join(tmpdir(), "maia-gate-lock-"));
  const record = join(directory, "record");
  writeFileSync(
    join(directory, "flock"),
    `#!/bin/sh\nprintf '%s|%s %s %s %s|%s' "$MAIA_GATE_LOCKED" "$1" "$2" "$3" "$4" "$5" > '${record}'\nexit ${String(status)}\n`,
  );
  chmodSync(join(directory, "flock"), 0o755);
  return { directory, record };
};

/**
 * Runs the gate with the fake flock first on PATH.
 * @param {ReadonlyArray<string>} arguments_ @param {Readonly<NodeJS.ProcessEnv>} [extra] @param {number} [flockStatus]
 */
const runWithFakeFlock = (arguments_, extra = {}, flockStatus = 7) => {
  const { directory, record } = fakeFlock(flockStatus);
  try {
    const { MAIA_GATE_LOCKED: _held, ...inherited } = process.env;
    const path = `${directory}${delimiter}${process.env.PATH ?? ""}`;
    const result = spawnSync(
      process.execPath,
      [
        join(repositoryRoot, "scripts/quality/gate/check-changed.mjs"),
        ...arguments_,
      ],
      {
        cwd: repositoryRoot,
        encoding: "utf8",
        env: { ...inherited, ...extra, ["PATH"]: path, ["TMPDIR"]: directory },
      },
    );
    return {
      directory,
      recorded: existsSync(record) ? readFileSync(record, "utf8") : undefined,
      status: result.status,
      stderr: result.stderr,
    };
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
};

/** What the gate asks of flock(1): a bounded wait on the host lock. @param {string} directory */
const lockRequest = (directory) =>
  `1|--timeout 900 --conflict-exit-code 75|${join(directory, "maia-gate.lock")}`;

/**
 * Runs the command line here, with the real host-lock adapter and the fake
 * flock first on PATH, against an empty fixture checkout whose change plans
 * a build, so nothing this worktree holds can stop it before the lock.
 * @param {import("node:test").TestContext} context
 * @param {Readonly<{ extra?: Readonly<Record<string, string>>; flockStatus?: number }>} [options]
 */
const lockedCommandLine = (context, { extra = {}, flockStatus = 7 } = {}) => {
  const { directory, record } = fakeFlock(flockStatus);
  const root = mkdtempSync(join(tmpdir(), "maia-gate-root-"));
  const names = ["PATH", "TMPDIR", ...Object.keys(extra)];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  context.after(() => {
    saved.forEach((value, name) => {
      if (value === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = value;
    });
    rmSync(directory, { force: true, recursive: true });
    rmSync(root, { force: true, recursive: true });
  });
  Object.assign(process.env, extra, {
    ["PATH"]: `${directory}${delimiter}${saved.get("PATH") ?? ""}`,
    ["TMPDIR"]: directory,
  });
  const errors = context.mock.method(console, "error", () => "");
  const status = runCommandLine({
    arguments_: ["--base", "origin/main"],
    environment: {},
    root,
    run: () => assert.fail("the gate ran without the lock"),
    scopeOf: () => ({ kind: "all", reason: "fixture" }),
  });
  const stderr = errors.mock.calls.map((call) => String(call.arguments[0]));
  const recorded = existsSync(record) ? readFileSync(record, "utf8") : "";
  return { directory, recorded, status, stderr: stderr.join("\n") };
};

void test("a gate reruns under the host lock and exits with its code", (context) => {
  const { directory, recorded, status } = lockedCommandLine(context);
  assert.equal(status, 7);
  assert.equal(recorded, lockRequest(directory));
});

void test("a gate that waited 15 minutes for the host lock stops and says a push does not need it", (context) => {
  const { status, stderr } = lockedCommandLine(context, { flockStatus: 75 });
  assert.equal(status, 1);
  assert.match(
    stderr,
    /^Another gate held the host lock for 15 minutes, .* pnpm check:changed --quick, and CI runs every check\.$/u,
  );
});

/** No host reaches this floor, so the real reading falls below it. */
const unreachableFloor = { ["MAIA_GATE_MIN_AVAILABLE_GB"]: "1000000000" };

void test("a gate below the memory floor refuses before its first check", () => {
  const result = spawnSync(
    process.execPath,
    [
      join(repositoryRoot, "scripts/quality/gate/check-changed.mjs"),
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
  assert.doesNotMatch(result.stdout, /Gate against|PASS|FAIL/u);
});

void test("the memory floor is checked under the host lock, not before it", (context) => {
  const { directory, recorded, status } = lockedCommandLine(context, {
    extra: unreachableFloor,
  });
  assert.equal(status, 7);
  assert.equal(recorded, lockRequest(directory));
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

/**
 * A fixture checkout whose install has one file group can write.
 * @param {import("node:test").TestContext} context
 */
const writableInstall = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-gate-install-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  mkdirSync(join(root, "node_modules"));
  chmodSync(join(root, "node_modules"), 0o755);
  writeFileSync(join(root, "node_modules/a.js"), "");
  chmodSync(join(root, "node_modules/a.js"), 0o664);
  return root;
};

/**
 * The command line's steps for a fixture whose change has `kind` of scope:
 * "lock" when it would take the host lock, "run" when it would run the gate
 * here.
 * @param {string} root @param {ReadonlyArray<string>} arguments_
 * @param {Readonly<{ held?: Readonly<NodeJS.ProcessEnv>; kind: "all" | "none" }>} change
 */
const commandLine = (root, arguments_, { held = {}, kind }) => {
  /** @type {Array<string>} */
  const calls = [];
  const code = runCommandLine({
    arguments_: ["--base", "origin/main", ...arguments_],
    environment: held,
    rerun: () => {
      calls.push("lock");
      return { status: 0 };
    },
    root,
    run: () => {
      calls.push("run");
      return 0;
    },
    scopeOf: () => ({ kind, reason: "fixture" }),
  });
  return { calls, code };
};

void test("a gate that plans a build refuses a group-writable install before it takes the lock", (context) => {
  const root = writableInstall(context);
  assert.throws(
    () =>
      runCommandLine({
        arguments_: ["--base", "origin/main"],
        environment: {},
        rerun: () => assert.fail("the gate took the lock before the check"),
        root,
        run: () => assert.fail("the gate ran"),
        scopeOf: () => ({ kind: "all", reason: "fixture" }),
      }),
    /^Error: node_modules\/a\.js is writable by group or others/u,
  );
});

void test("the install check runs once, before the lock, and only for a planned build", (context) => {
  const root = writableInstall(context);
  assert.deepEqual(commandLine(root, [], { kind: "none" }).calls, ["lock"]);
  assert.deepEqual(commandLine(root, ["--quick"], { kind: "all" }).calls, [
    "run",
  ]);
  const underTheLock = commandLine(root, [], {
    held: { ["MAIA_GATE_LOCKED"]: "1" },
    kind: "all",
  });
  assert.deepEqual(underTheLock.calls, ["run"]);
});

/** CI's Metrics job's `SIZE_METRICS`: the CLI size that always needs a verdict. */
const ciSizeMetrics =
  "cli.standalone.bytes,package.pack.bytes[@maiaos/cli],package.pack.unpacked_bytes[@maiaos/cli],package.pack.files[@maiaos/cli]";

/** @typedef {import("../change-scope.mjs").ChangeScope} Scope */
/** @typedef {import("../../metrics/snapshot/index.mjs").Snapshot} Snapshot */

/**
 * The gate's exact metrics step for a scope, or none.
 * @param {Scope} scope
 * @param {Readonly<{ base?: string; quick?: boolean; root?: string }>} [options]
 */
const exactMetrics = (
  scope,
  { base = "origin/main", quick = false, root = repositoryRoot } = {},
) => {
  const steps = planGate({
    base,
    changedPaths: ["services/node/src/a.ts"],
    environment,
    quick,
    root,
    scope,
  }).filter(({ name }) => name === "exact metrics");
  assert.ok(steps.length < 2);
  return steps[0];
};

/** @param {string} digit @param {Snapshot["measurements"]} measurements @returns {Snapshot} */
const measured = (digit, measurements) => ({
  createdAt: "2026-12-13T00:00:00.000Z",
  environment: {
    arch: "x64",
    ci: false,
    cpuCount: 12,
    cpuModel: "m",
    loadAverage: [1, 1, 1],
    memoryBytes: 1,
    node: "v24.24.0",
    platform: "linux",
  },
  measurements,
  schema: "maia.metrics/v1",
  source: { dirty: false, revision: digit.repeat(40) },
  suites: ["size", "health"],
});

/**
 * The metrics that fail the full gate for a change of `scope` from `base` to
 * `head`, given the change's own trailers: the gate must plan CI's exact
 * suites, with the CLI size CI requires, against the merge base.
 * @param {Scope} scope
 * @param {Readonly<{ base: Snapshot; head: Snapshot; trailers?: string }>} change
 */
const gateFailures = (scope, { base, head, trailers = "" }) => {
  const step = exactMetrics(scope);
  assert.ok(step, "the full gate runs CI's exact metrics");
  /** @param {string} name */
  const option = (name) => step.arguments[step.arguments.indexOf(name) + 1];
  assert.equal(option("--suite"), "size,health");
  assert.equal(option("--require"), ciSizeMetrics);
  assert.equal(option("--base"), option("--accepted-since"));
  const acceptances = parseAcceptances(trailers);
  const rows = compareSnapshots({ acceptances, base, head, mode: "stored" });
  return failingRows(rows).map(({ key }) => key);
};

/** @type {Scope} */
const nodeChange = {
  kind: "packages",
  names: ["@maiaos/node"],
  reason: "services/node",
};

/** @param {string} digit @param {number} grown */
const nodePack = (digit, grown) =>
  measured(digit, [
    {
      metric: "package.pack.bytes",
      subject: "@maiaos/node",
      value: 90_000 + grown,
    },
    {
      metric: "package.pack.unpacked_bytes",
      subject: "@maiaos/node",
      value: 400_000 + grown * 4,
    },
  ]);

const packKeys = [
  "package.pack.bytes[@maiaos/node]",
  "package.pack.unpacked_bytes[@maiaos/node]",
];
const packChange = { base: nodePack("a", 0), head: nodePack("b", 5199) };

/** The change's own trailer values accepting `keys`. @param {ReadonlyArray<string>} keys */
const accepting = (keys) => ({
  ...packChange,
  trailers: keys.map((key) => `${key} The Node ships the proxy`).join("\n"),
});

/** @param {string} digit @param {number} value */
const webDependencies = (digit, value) =>
  measured(digit, [
    { metric: "dependencies.production", subject: "@maiaos/web", value },
  ]);

void test("a Node pack growth the size of #485 fails the full gate", () => {
  assert.deepEqual(gateFailures(nodeChange, packChange).toSorted(), packKeys);
});

void test("a trailer accepts the one metric key it names, and a key without its subject accepts none", () => {
  const [packed = "", unpacked = ""] = packKeys;
  assert.deepEqual(gateFailures(nodeChange, accepting([packed])), [unpacked]);
  assert.deepEqual(
    gateFailures(nodeChange, accepting(["package.pack.bytes"])).toSorted(),
    packKeys,
  );
  assert.deepEqual(gateFailures(nodeChange, accepting(packKeys)), []);
});

void test("a web dependency the size of #477 fails the full gate's health suite", () => {
  /** @type {Scope} */
  const web = { kind: "packages", names: ["@maiaos/web"], reason: "apps/web" };
  const change = {
    base: webDependencies("a", 9),
    head: webDependencies("b", 12),
  };
  assert.deepEqual(gateFailures(web, change), [
    "dependencies.production[@maiaos/web]",
  ]);
});

void test("the quick checks and a documentation change never run the metrics", () => {
  assert.equal(exactMetrics({ kind: "none", reason: "docs" }), undefined);
  /** @type {ReadonlyArray<Scope>} */
  const scopes = [
    nodeChange,
    { kind: "tooling", reason: "scripts" },
    { kind: "all", reason: "turbo.json" },
  ];
  scopes.forEach((scope) => {
    assert.equal(exactMetrics(scope, { quick: true }), undefined);
  });
});

/**
 * A fixture clone whose HEAD and the `upstream` branch each added a commit
 * after the commit it returns, their merge base.
 * @param {import("node:test").TestContext} context
 */
const forkedClone = (context) => {
  const root = mkdtempSync(join(tmpdir(), "maia-exact-metrics-"));
  context.after(() => {
    rmSync(root, { force: true, recursive: true });
  });
  initializeFixtureRepository(root);
  /** @param {ReadonlyArray<string>} arguments_ */
  const git = (arguments_) =>
    runIsolatedGit({ arguments: arguments_, cwd: root });
  /** @param {string} name */
  const commit = (name) => {
    writeFileSync(join(root, name), name);
    git(["add", name]);
    git(["commit", "--quiet", "-m", name]);
    return git(["rev-parse", "HEAD"]).trim();
  };
  const fork = commit("a");
  git(["branch", "upstream"]);
  commit("b");
  git(["switch", "--quiet", "upstream"]);
  commit("c");
  git(["switch", "--quiet", "-"]);
  return { fork, root };
};

void test("the exact metrics compare with the merge base and count the change's own trailers", (context) => {
  const { fork, root } = forkedClone(context);
  const step = exactMetrics(nodeChange, { base: "upstream", root });
  assert.ok(step, "the full gate runs CI's exact metrics");
  assert.deepEqual(step.arguments.slice(1, 5), [
    "--base",
    "upstream",
    "--accepted-since",
    "upstream",
  ]);
  assert.deepEqual(step.atStart?.().arguments.slice(1, 5), [
    "--base",
    fork,
    "--accepted-since",
    fork,
  ]);
});

void test("the format scripts cover the extensions folder with the other workspace containers", () => {
  /** @type {{ scripts: Record<string, string> }} */
  const manifest = JSON.parse(
    readFileSync(join(repositoryRoot, "package.json"), "utf8"),
  );
  assert.deepEqual(
    ["format", "format:check"].map((name) =>
      /"\{([^}]+)\}\/\*\*\/\*"/u
        .exec(manifest.scripts[name] ?? "")?.[1]
        ?.split(","),
    ),
    [
      ["apps", "extensions", "packages", "services"],
      ["apps", "extensions", "packages", "services"],
    ],
  );
});
