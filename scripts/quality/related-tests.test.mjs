import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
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

import {
  judgeRuns,
  relatedTests,
  staleDependencies,
  testsOf,
  vitestPackages,
} from "./related-tests.mjs";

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

void test("an untracked or deleted path relates nothing", () => {
  const files = { "scripts/a.test.mjs": 'read("scripts/gone.json");' };
  assert.deepEqual(related(files, ["scripts/gone.json"]), []);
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

/** @param {string} name @param {Record<string, string>} [dependencies] */
const manifest = (name, dependencies = {}) =>
  JSON.stringify({ dependencies, name });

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

const known = [
  {
    host: "darwin",
    reason: "macOS adds a variable",
    row: "DX-HOST-1",
    test: "a.test.mjs > one",
  },
];

void test("a failure listed for this host prints and passes; any other failure blocks", () => {
  assert.deepEqual(
    judgeRuns(
      [{ failed: ["a.test.mjs > one"], passed: false }],
      known,
      "darwin",
    ),
    {
      blocking: [],
      known: ["a.test.mjs > one"],
      unnamed: false,
    },
  );
  // Listed for macOS, so a Linux host still blocks on it.
  assert.deepEqual(
    judgeRuns([{ failed: ["a.test.mjs > one"], passed: false }], known, "linux")
      .blocking,
    ["a.test.mjs > one"],
  );
  assert.deepEqual(
    judgeRuns(
      [
        { failed: ["a.test.mjs > one"], passed: false },
        { failed: ["b.test.ts > two"], passed: false },
      ],
      known,
      "darwin",
    ).blocking,
    ["b.test.ts > two"],
  );
});

void test("a run that fails without naming a test fails as a whole", () => {
  assert.equal(
    judgeRuns([{ failed: [], passed: false }], known, "darwin").unnamed,
    true,
  );
  assert.equal(
    judgeRuns([{ failed: [], passed: true }], known, "darwin").unnamed,
    false,
  );
});

const suiteWithAFailure = [
  'import { describe, test } from "node:test";',
  'describe("suite", () => {',
  '  test("passes", () => {});',
  '  test("fails", () => { throw new Error("no"); });',
  "});",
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

void test("the reporter writes one line per failed test, not per suite around it", () => {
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
    assert.deepEqual(reportedNames(report), ["fails"]);
  });
});
