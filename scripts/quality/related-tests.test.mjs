import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import console from "node:console";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import process from "node:process";
import test from "node:test";

import { repositoryRoot } from "../dev/environment.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../lib/git-fixture-environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../lib/process.mjs";

import {
  judgeRuns,
  plannedRelatedTestFiles,
  runRelatedTests,
  staleDependencies,
  testsOf,
  vitestLeftUnnamed,
  vitestPackages,
} from "./related-tests.mjs";

Object.assign(
  process.env,
  Object.fromEntries(gitFixtureInjectedEnvironmentEntries),
);

/** A repository of `files` in a new directory. @param {Readonly<Record<string, string>>} files */
const withRepository = (files, /** @type {(root: string) => void} */ body) => {
  const root = mkdtempSync(join(tmpdir(), "maia-related-tests-"));
  try {
    Object.entries(files).forEach(([path, text]) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    });
    body(root);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("a package whose test script is vitest run lists its test roots", () => {
  const files = {
    "apps/cli/package.json": JSON.stringify({
      scripts: { test: "tsc && node --test" },
    }),
    "services/node/package.json": JSON.stringify({
      scripts: { test: "vitest run --maxWorkers=2 src scripts" },
    }),
  };
  withRepository(files, (root) => {
    assert.deepEqual(vitestPackages(root, Object.keys(files)), [
      { directory: "services/node", roots: ["src", "scripts"] },
    ]);
  });
});

void test("a Vitest package's tests are the related tests under its roots", () => {
  const node = { directory: "services/node", roots: ["src", "scripts"] };
  assert.deepEqual(
    testsOf(node, [
      { builtCode: false, distance: 1, path: "services/node/src/a.test.ts" },
      { builtCode: false, distance: 1, path: "services/node/e2e/b.test.ts" },
      { builtCode: false, distance: 1, path: "services/nodes/src/c.test.ts" },
    ]).map(({ path }) => path),
    ["services/node/src/a.test.ts"],
  );
});

const BUILDS = { build: "tsc" };

/**
 * A workspace manifest that builds, unless `scripts` says otherwise.
 * @param {string} name @param {Record<string, string>} [dependencies] @param {Record<string, string>} [scripts]
 */
const manifest = (name, dependencies = {}, scripts = BUILDS) =>
  JSON.stringify({ dependencies, name, scripts });

const workspace = {
  "packages/protocol/dist/index.js": "",
  "packages/protocol/package.json": manifest("@maiaos/protocol"),
  "packages/protocol/src/index.ts": "",
  "packages/sdk/package.json": manifest("@maiaos/sdk", {
    ["@maiaos/protocol"]: "workspace:*",
  }),
  "packages/sdk/src/index.ts": "",
  "services/node/package.json": manifest("@maiaos/node", {
    ["@maiaos/sdk"]: "workspace:*",
    effect: "4.0.0",
  }),
};
const trackedSources = Object.keys(workspace).filter(
  (path) => !path.includes("/dist/"),
);

/** Sets a path's modification time to `day` of January 2026. @param {string} root @param {string} path @param {number} day */
const touch = (root, path, day) => {
  const time = new Date(Date.UTC(2026, 0, day));
  utimesSync(join(root, path), time, time);
};

void test("a workspace dependency, direct or not, is stale when its dist is missing or older than its source", () => {
  withRepository(workspace, (root) => {
    trackedSources.forEach((path) => {
      touch(root, path, 1);
    });
    touch(root, "packages/protocol/dist", 2);
    // The sdk was never built: its dist is missing.
    assert.deepEqual(staleDependencies(root, "services/node", trackedSources), [
      "@maiaos/sdk",
    ]);
    mkdirSync(join(root, "packages/sdk/dist"));
    touch(root, "packages/sdk/dist", 2);
    assert.deepEqual(
      staleDependencies(root, "services/node", trackedSources),
      [],
    );
    // An edit of the protocol's source after its build makes it stale.
    touch(root, "packages/protocol/src/index.ts", 3);
    assert.deepEqual(staleDependencies(root, "services/node", trackedSources), [
      "@maiaos/protocol",
    ]);
  });
});

void test("a workspace dependency with no build script is never stale: its consumers read its files as they are", () => {
  const files = {
    "apps/web/package.json": manifest("@maiaos/web", {
      ["@maiaos/extensions"]: "workspace:*",
    }),
    "extensions/maia/board/extension.json": "{}",
    "extensions/package.json": manifest("@maiaos/extensions", {}, {}),
  };
  withRepository(files, (root) => {
    assert.deepEqual(
      staleDependencies(root, "apps/web", Object.keys(files)),
      [],
    );
  });
});

const known = [
  {
    host: "darwin",
    reason: "macOS adds a variable",
    row: "DX-HOST-1",
    test: "a.test.mjs > one",
  },
];

/** A run that failed the named tests. @param {Array<string>} failed */
const failing = (...failed) => ({ failed, unexplained: false });

void test("a failure listed for this host prints and passes; any other failure blocks", () => {
  assert.deepEqual(judgeRuns([failing("a.test.mjs > one")], known, "darwin"), {
    blocking: [],
    known: ["a.test.mjs > one"],
    unnamed: false,
  });
  // Listed for macOS, so a Linux host still blocks on it.
  assert.deepEqual(
    judgeRuns([failing("a.test.mjs > one")], known, "linux").blocking,
    ["a.test.mjs > one"],
  );
  assert.deepEqual(
    judgeRuns(
      [failing("a.test.mjs > one"), failing("b.test.ts > two")],
      known,
      "darwin",
    ).blocking,
    ["b.test.ts > two"],
  );
});

void test("a run that failed for a cause its report does not name blocks, though its named failures are listed", () => {
  const verdict = judgeRuns(
    [{ failed: ["a.test.mjs > one"], unexplained: true }],
    known,
    "darwin",
  );
  assert.deepEqual(verdict.blocking, []);
  assert.equal(verdict.unnamed, true);
});

void test("Vitest output names a failed hook or an unhandled error its report leaves out", () => {
  assert.equal(
    vitestLeftUnnamed("\u001B[31m⎯⎯⎯ Failed Suites 2 ⎯⎯⎯\u001B[39m"),
    true,
  );
  assert.equal(vitestLeftUnnamed("Vitest caught 1 unhandled error"), true);
  assert.equal(
    vitestLeftUnnamed("⎯⎯⎯ Failed Tests 1 ⎯⎯⎯\n Test Files  1 failed (1)"),
    false,
  );
});

const suiteWithAFailure = [
  'import { describe, test } from "node:test";',
  'describe("suite", () => {',
  '  test("passes", () => {});',
  '  test("fails", () => { throw new Error("no"); });',
  "});",
  'test("leaks", () => { setTimeout(() => { throw new Error("late"); }, 1); });',
  'test("waits", () => new Promise((resolve) => { setTimeout(resolve, 50); }));',
].join("\n");

/** The test names a report holds. @param {string} report */
const reportedNames = (report) =>
  readFileSync(report, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      /** @type {{ name: string }} */
      const failure = JSON.parse(line);
      return failure.name;
    });

void test("the reporter names a failed test with its suites, and an escaped error by its file", () => {
  withRepository({ "a.test.mjs": suiteWithAFailure }, (root) => {
    const report = join(root, "report.jsonl");
    const reporter = join(
      repositoryRoot,
      "scripts/quality/related-tests-reporter.mjs",
    );
    // A clean environment: inside node --test, a child run would report to it.
    const { status } = spawnSync(
      process.execPath,
      [
        "--test",
        `--test-reporter=${reporter}`,
        `--test-reporter-destination=${report}`,
        "a.test.mjs",
      ],
      { cwd: root, env: { ["PATH"]: process.env.PATH } },
    );
    assert.equal(status, 1);
    // The suite failed because its test did: one line, for the test. The
    // error that escaped "leaks" after it ended gets a line with no name.
    assert.deepEqual(reportedNames(report), ["suite > fails", ""]);
  });
});

/** @returns {Readonly<Record<string, string>>} */
const exitStatusFixture = () => ({
  ".github/workflows/ci.yml": "name: CI\n",
  "packages/protocol/src/a.ts": "export const a = 1;\n",
  "scripts/bad.mjs": "export const bad = 1;\n",
  "scripts/bad.test.mjs":
    'import test from "node:test"; import "./bad.mjs"; test("bad", () => { throw new Error("fail"); });\n',
  "scripts/fixture.test.mjs":
    'import test from "node:test"; const d = "packages/protocol"; test("f", () => { throw new Error(d); });\n',
  "scripts/gone.json": "{}\n",
  "scripts/lib/test-environment.mjs": "export {};\n",
  "scripts/ok.mjs":
    'export const g = ".github/workflows/*.yml"; export const p = "packages/protocol";\n',
  "scripts/ok.test.mjs":
    'import test from "node:test"; import "./ok.mjs"; const r = "scripts/gone.json"; test("ok", () => { void r; });\n',
  "scripts/quality/known-test-failures.json": '{"entries":[]}\n',
  "scripts/quality/related-tests-reporter.mjs": readFileSync(
    join(repositoryRoot, "scripts/quality/related-tests-reporter.mjs"),
    "utf8",
  ),
});

void test("runRelatedTests preserves exit statuses across empty, missing-base, edit, deletion, glob, directory and fixture diffs", () => {
  withRepository(exitStatusFixture(), (root) => {
    initializeFixtureRepository(root);
    runIsolatedGit({ arguments: ["branch", "-M", "main"], cwd: root });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({ arguments: ["commit", "-qm", "base"], cwd: root });
    assert.equal(runRelatedTests({ base: "main", root }), 0);
    assert.equal(runRelatedTests({ base: "missing", root }), 0);
    writeFileSync(join(root, ".github/workflows/ci.yml"), "name: CI\n# edit\n");
    writeFileSync(
      join(root, "packages/protocol/src/a.ts"),
      "export const a = 2;\n",
    );
    rmSync(join(root, "scripts/gone.json"));
    assert.equal(runRelatedTests({ base: "main", root }), 0);
    writeFileSync(join(root, "scripts/bad.mjs"), "export const bad = 2;\n");
    assert.equal(runRelatedTests({ base: "main", root }), 1);
  });
});

const remoteHostFixture = {
  "scripts/quality/known-test-failures.json": '{"entries":[]}\n',
  "services/node/src/remote/host/script.ts": "export const a = 1;\n",
  "services/node/src/remote/install/install.integration.test.ts":
    'import "../host/script.js";\n',
  "services/node/src/remote/install/plan.test.ts":
    'import "../host/script.js";\n',
  "services/node/src/session/start.integration.test.ts":
    'import "../remote/host/script.js";\n',
};

void test("a change to a remote host script prints the built command that runs its integration tests, and builds nothing", (t) => {
  const printed = t.mock.method(console, "info", t.mock.fn());
  withRepository(remoteHostFixture, (root) => {
    initializeFixtureRepository(root);
    runIsolatedGit({ arguments: ["branch", "-M", "main"], cwd: root });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({ arguments: ["commit", "-qm", "base"], cwd: root });
    writeFileSync(
      join(root, "services/node/src/remote/host/script.ts"),
      "export const a = 2;\n",
    );
    runRelatedTests({ base: "main", root });
    assert.ok(!existsSync(join(root, "services/node/dist")));
  });
  const lines = printed.mock.calls.map((call) => String(call.arguments[0]));
  assert.ok(
    lines.includes(
      "Before pushing, run the built tests of this remote host script change: pnpm --filter @maiaos/node... build && pnpm --dir services/node exec vitest run --maxWorkers=2 src/remote/install/install.integration.test.ts",
    ),
    lines.join("\n"),
  );
});

void test("a change to a file the CLI's generator names runs the CLI script tests, so a stale generated row blocks", () => {
  withRepository(
    {
      ...exitStatusFixture(),
      "apps/cli/scripts/tree.mjs":
        'export const tree = "apps/cli/src/tree.ts";\n',
      "apps/cli/scripts/tree.test.mjs":
        'import { readFileSync } from "node:fs"; import test from "node:test"; import { tree } from "./tree.mjs"; test("current", () => { if (readFileSync(tree, "utf8") !== "fresh\\n") throw new Error("stale"); });\n',
      "apps/cli/src/tree.ts": "fresh\n",
    },
    (root) => {
      initializeFixtureRepository(root);
      runIsolatedGit({ arguments: ["branch", "-M", "main"], cwd: root });
      runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
      runIsolatedGit({ arguments: ["commit", "-qm", "base"], cwd: root });
      writeFileSync(join(root, "apps/cli/src/tree.ts"), "stale\n");
      assert.deepEqual(plannedRelatedTestFiles({ base: "main", root }), [
        "apps/cli/scripts/tree.test.mjs",
      ]);
      assert.equal(runRelatedTests({ base: "main", root }), 1);
    },
  );
});

/** `<folder>/<name>-<n>.test.ts` for each `n` below `count`. @param {string} folder @param {string} name @param {number} count */
const numberedTests = (folder, name, count) =>
  Array.from(
    { length: count },
    (_, index) => `${folder}/${name}-${String(index)}.test.ts`,
  );

const applicationFolder = "services/node/src/application";
const deleted = numberedTests(applicationFolder, "a", 4);
const added = numberedTests(applicationFolder, "m", 29);
// A live test that names a deleted one still relates to the change.
const reader = `${applicationFolder}/z.test.ts`;

const deletedTestsFixture = {
  ...Object.fromEntries(deleted.map((path) => [path, ""])),
  [reader]: `read("${applicationFolder}/a-0.test.ts");`,
  "services/node/package.json": '{"scripts":{"test":"vitest run src"}}',
};

void test("deleted tests take no Vitest slot, and the live tests that name them still run", () => {
  withRepository(deletedTestsFixture, (root) => {
    initializeFixtureRepository(root);
    runIsolatedGit({ arguments: ["branch", "-M", "main"], cwd: root });
    runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
    runIsolatedGit({ arguments: ["commit", "-qm", "base"], cwd: root });
    // Two staged deletions and two unstaged; 28 staged additions, one untracked.
    runIsolatedGit({
      arguments: ["rm", "-q", ...deleted.slice(0, 2)],
      cwd: root,
    });
    deleted.slice(2).forEach((path) => {
      rmSync(join(root, path));
    });
    added.forEach((path) => {
      writeFileSync(join(root, path), "");
    });
    runIsolatedGit({ arguments: ["add", ...added.slice(1)], cwd: root });
    assert.deepEqual(
      plannedRelatedTestFiles({ base: "main", root }),
      [...added, reader].toSorted(),
    );
  });
});

void test("the extensions package is a Vitest package too", () => {
  const files = {
    "extensions/package.json": JSON.stringify({
      scripts: { test: "vitest run maia" },
    }),
  };
  withRepository(files, (root) => {
    assert.deepEqual(vitestPackages(root, Object.keys(files)), [
      { directory: "extensions", roots: ["maia"] },
    ]);
  });
});
