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

import { repositoryRoot } from "../../dev/environment.mjs";
import {
  initializeFixtureRepository,
  runIsolatedGit,
} from "../../lib/process.mjs";
import { gitFixtureInjectedEnvironmentEntries } from "../../lib/testing/git-fixture-environment.mjs";

import {
  judgeRuns,
  plannedRelatedTestFiles,
  relatedTests,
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

/**
 * The related tests of a change to `changed` in a repository of `files`.
 * @param {Readonly<Record<string, string>>} files @param {ReadonlyArray<string>} changed
 */
const related = (files, changed) =>
  relatedTests({
    changedPaths: changed,
    read: (path) => files[path] ?? "",
    trackedPaths: Object.keys(files),
  }).map(({ distance, path }) => `${String(distance)} ${path}`);

void test("a changed test, and the tests that import a changed module however far, relate nearest first", () => {
  const files = {
    "scripts/a.mjs": "export const a = 1;",
    "scripts/a.test.mjs": 'import { a } from "./a.mjs";',
    "scripts/b.mjs": 'import { a } from "./a.mjs";',
    "scripts/b.test.mjs": 'import { b } from "./b.mjs";',
    "scripts/c.test.mjs": "",
    "scripts/d.test.mjs": "",
  };
  assert.deepEqual(related(files, ["scripts/a.mjs", "scripts/d.test.mjs"]), [
    "0 scripts/d.test.mjs",
    "1 scripts/a.test.mjs",
    "2 scripts/b.test.mjs",
  ]);
});

void test("a TypeScript import of the emitted .js name reaches the .ts source", () => {
  const files = {
    "services/node/src/x.test.ts": 'import { y } from "./y.js";',
    "services/node/src/y.ts": "export const y = 1;",
  };
  assert.deepEqual(related(files, ["services/node/src/y.ts"]), [
    "1 services/node/src/x.test.ts",
  ]);
});

void test("a test that names a changed file, from the root or its own package, relates to it", () => {
  const files = {
    "apps/desktop/package.json": "{}",
    "apps/desktop/README.md": "",
    "apps/desktop/scripts/foundation.test.mjs": 'read("README.md");',
    "package.json": "{}",
    "packages/protocol/src/session-guard/contract.ts": "",
    "scripts/quality/contract.test.mjs":
      'read("packages/protocol/src/session-guard/contract.ts");',
  };
  assert.deepEqual(
    related(files, [
      "apps/desktop/README.md",
      "packages/protocol/src/session-guard/contract.ts",
    ]),
    [
      "1 apps/desktop/scripts/foundation.test.mjs",
      "1 scripts/quality/contract.test.mjs",
    ],
  );
});

void test("a module that names a changed folder reaches its own tests, not its importers' tests", () => {
  const files = {
    "packages/protocol/src/index.ts": "",
    "scripts/exports.mjs": 'join(root, "packages/protocol");',
    "scripts/exports.test.mjs": 'import { check } from "./exports.mjs";',
    // A test names folders to build its fixtures: that relates nothing.
    "scripts/fixture.test.mjs": 'mkdir("packages/protocol");',
    "scripts/user.mjs": 'import { check } from "./exports.mjs";',
    "scripts/user.test.mjs": 'import { use } from "./user.mjs";',
  };
  assert.deepEqual(related(files, ["packages/protocol/src/index.ts"]), [
    "2 scripts/exports.test.mjs",
  ]);
});

void test("a glob names the folder before its first wildcard", () => {
  const files = {
    ".github/workflows/ci.yml": "",
    "scripts/workflows.mjs": 'glob(".github/workflows/*.yml");',
    "scripts/workflows.test.mjs": 'import "./workflows.mjs";',
  };
  assert.deepEqual(related(files, [".github/workflows/ci.yml"]), [
    "2 scripts/workflows.test.mjs",
  ]);
});

void test("a test that runs built code, itself or through a module it imports, is marked for CI", () => {
  /** @type {Readonly<Record<string, string>>} */
  const files = {
    "services/node/src/a.integration.test.ts": 'import "./x.js";',
    "services/node/src/b.test.ts": 'import "./testing/built.js";',
    "services/node/src/c.test.ts": 'import "./x.js";',
    "services/node/src/testing/built.ts":
      'const bin = new URL("../../dist/bin/", import.meta.url); import "../x.js";',
    "services/node/src/x.ts": "",
  };
  assert.deepEqual(
    relatedTests({
      changedPaths: ["services/node/src/x.ts"],
      read: (path) => files[path] ?? "",
      trackedPaths: Object.keys(files),
    }).map(({ builtCode, path }) => `${String(builtCode)} ${path}`),
    [
      "true services/node/src/a.integration.test.ts",
      "false services/node/src/c.test.ts",
      "true services/node/src/b.test.ts",
    ],
  );
});

void test("a deleted module still relates the tests that import or name it", () => {
  const files = {
    "scripts/a.test.mjs": 'import { gone } from "./gone.mjs";',
    "scripts/b.test.mjs": 'read("scripts/gone.json");',
  };
  assert.deepEqual(related(files, ["scripts/gone.json", "scripts/gone.mjs"]), [
    "1 scripts/a.test.mjs",
    "1 scripts/b.test.mjs",
  ]);
});

void test("an import without an extension reaches a .tsx module or folder index", () => {
  const files = {
    "apps/web/src/field.test.tsx": 'import { Field } from "./field";',
    "apps/web/src/field.tsx": "",
    "apps/web/src/panel.test.tsx": 'import { Panel } from "./panel";',
    "apps/web/src/panel/index.tsx": "",
  };
  assert.deepEqual(
    related(files, ["apps/web/src/field.tsx", "apps/web/src/panel/index.tsx"]),
    ["1 apps/web/src/field.test.tsx", "1 apps/web/src/panel.test.tsx"],
  );
});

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
      "scripts/quality/gate-checks/related-tests-reporter.mjs",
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

void test("trailing-slash and single-segment folder literals require an exact slash boundary, and an empty diff selects nothing", () => {
  const files = {
    "packages/protocol/src/index.ts": "",
    "scripts/one-segment.mjs": 'join(root, "packages");',
    "scripts/one-segment.test.mjs": 'import "./one-segment.mjs";',
    "scripts/trailing-slash.mjs": 'join(root, "packages/protocol/");',
    "scripts/trailing-slash.test.mjs": 'import "./trailing-slash.mjs";',
  };
  assert.deepEqual(related(files, []), []);
  assert.deepEqual(related(files, ["packages/protocol/src/index.ts"]), []);
  assert.deepEqual(related(files, ["packages/protocol//index.ts"]), [
    "2 scripts/trailing-slash.test.mjs",
  ]);
});

const hundredFifteenModules = Array.from(
  { length: 115 },
  (_, index) => `services/node/src/m-${String(index)}.ts`,
);

/** @type {Readonly<Record<string, string>>} */
const indexedSelectionFixture = {
  ...Object.fromEntries(hundredFifteenModules.map((path) => [path, ""])),
  "scripts/fixture.test.mjs":
    'mkdir("packages/protocol"); glob(".github/workflows/*.yml");',
  "scripts/folder.mjs": 'join(root, "packages/protocol");',
  "scripts/folder.test.mjs": 'import "./folder.mjs";',
  "scripts/glob.mjs": 'glob(".github/workflows/{ci,publish}.yml");',
  "scripts/glob.test.mjs": 'import "./glob.mjs";',
  "scripts/gone.test.mjs": 'read("scripts/gone.json");',
  "services/node/src/a.integration.test.ts": 'import "./m-0.js";',
  "services/node/src/built.test.ts": 'import "./built.js";',
  "services/node/src/built.ts": 'const d = "../../dist/x"; import "./m-1.js";',
  "services/node/src/direct.test.ts": "",
  "services/node/src/unit.test.ts": 'import "./m-114.js";',
};

void test("orders selections, distances and builtCode across a 120-path diff of edits, deletions, globs, folders and fixtures", () => {
  const changedPaths = [
    ...hundredFifteenModules,
    ".github/workflows/ci.yml",
    "docs/index.mdx",
    "packages/protocol/src/a.ts",
    "scripts/gone.json",
    "services/node/src/direct.test.ts",
  ];
  assert.equal(new Set(changedPaths).size, 120);
  const selected = relatedTests({
    changedPaths,
    read: (path) => indexedSelectionFixture[path] ?? "",
    trackedPaths: Object.keys(indexedSelectionFixture),
  }).map(
    ({ builtCode, distance, path }) =>
      `${String(distance)} ${String(builtCode)} ${path}`,
  );
  assert.deepEqual(selected, [
    "0 false services/node/src/direct.test.ts",
    "1 false scripts/gone.test.mjs",
    "1 true services/node/src/a.integration.test.ts",
    "1 false services/node/src/unit.test.ts",
    "2 false scripts/folder.test.mjs",
    "2 false scripts/glob.test.mjs",
    "2 true services/node/src/built.test.ts",
  ]);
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
  "scripts/quality/gate-checks/related-tests-reporter.mjs": readFileSync(
    join(
      repositoryRoot,
      "scripts/quality/gate-checks/related-tests-reporter.mjs",
    ),
    "utf8",
  ),
  "scripts/quality/test-policy/known-test-failures.json": '{"entries":[]}\n',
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
  "scripts/quality/test-policy/known-test-failures.json": '{"entries":[]}\n',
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
