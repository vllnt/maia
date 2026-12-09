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
import { dirname, join, posix } from "node:path";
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

const referenceCodePattern = /\.(?:[cm]?[jt]sx?)$/u;
const referenceTestPattern = /\.test\.(?:[cm]?[jt]sx?)$/u;
const referenceBuiltPattern = /["'`](?:\.\.\/)+dist\//u;
const referenceImportPattern =
  /(?:\bfrom|\bimport|\brequire)\s*\(?\s*["'](\.{1,2}\/[^"'\n]+)["']/gu;
const referenceLiteralPattern =
  /["'`]((?:\.{1,2}\/)*\.?[\w@-][\w@.*{},-]*(?:\/[\w@.*{},-]*)*)["'`]/gu;

/** @param {string} path @param {ReadonlySet<string>} tracked @returns {string} */
const referencePackageRoot = (path, tracked) => {
  const folder = posix.dirname(path);
  if (folder === ".") return "";
  return tracked.has(`${folder}/package.json`)
    ? folder
    : referencePackageRoot(folder, tracked);
};

/** @param {string} from @param {string} specifier @param {ReadonlySet<string>} tracked */
const referenceResolveImport = (from, specifier, tracked) => {
  const path = posix.join(posix.dirname(from), specifier);
  const typed = path.replace(/\.([cm]?)js(x?)$/u, ".$1ts$2");
  return [
    path,
    typed,
    typed.replace(/\.ts$/u, ".tsx"),
    `${path}.ts`,
    `${path}.tsx`,
    `${path}/index.ts`,
    `${path}/index.tsx`,
  ].find((candidate) => tracked.has(candidate));
};

/**
 * Unindexed reference literal matcher (`changed.filter` over every candidate).
 * @param {Readonly<{ module: string; packageRoot: string }>} source
 * @param {string} literal
 * @param {ReadonlyArray<string>} changed
 */
const referenceNamedPaths = ({ module, packageRoot }, literal, changed) => {
  const glob = literal.search(/[*{]/u);
  const text =
    glob === -1 ? literal : literal.slice(0, literal.lastIndexOf("/", glob));
  const folder = posix.dirname(module);
  const candidates = /^\.{1,2}\//u.test(literal)
    ? [posix.join(folder, text)]
    : [text, posix.join(packageRoot, text), posix.join(folder, text)];
  const folders = !referenceTestPattern.test(module);
  return changed.filter((path) =>
    candidates.some(
      (candidate) =>
        path === candidate ||
        (folders &&
          candidate.split("/").length >= 2 &&
          path.startsWith(`${candidate}/`)),
    ),
  );
};

/**
 * @typedef {Readonly<{ path: string; spreads: boolean }>} ReferenceReached
 * @typedef {Map<string, Set<string>>} ReferenceEdges
 * @typedef {Readonly<{ built: Array<string>; importers: ReferenceEdges; readers: ReferenceEdges }>} ReferenceGraph
 */

/** @param {ReferenceEdges} edges @param {string} target @param {string} module */
const addReferenceEdge = (edges, target, module) => {
  edges.set(target, (edges.get(target) ?? new Set()).add(module));
};

/**
 * @param {Readonly<{ changed: ReadonlyArray<string>; paths: ReadonlyArray<string>; read: (path: string) => string }>} input
 * @returns {ReferenceGraph}
 */
const buildReferenceGraph = ({ changed, paths, read }) => {
  const tracked = new Set(paths);
  /** @type {ReferenceGraph} */
  const graph = { built: [], importers: new Map(), readers: new Map() };
  paths
    .filter((path) => referenceCodePattern.test(path))
    .forEach((module) => {
      const text = read(module);
      const source = {
        module,
        packageRoot: referencePackageRoot(module, tracked),
      };
      if (referenceBuiltPattern.test(text)) graph.built.push(module);
      [...text.matchAll(referenceImportPattern)].forEach(
        ([, specifier = ""]) => {
          const target = referenceResolveImport(module, specifier, tracked);
          if (target !== undefined && target !== module)
            addReferenceEdge(graph.importers, target, module);
        },
      );
      [...text.matchAll(referenceLiteralPattern)]
        .map(([, literal = ""]) => literal)
        .filter((literal) => literal.includes("/") || /\.\w+$/u.test(literal))
        .flatMap((literal) => referenceNamedPaths(source, literal, changed))
        .filter((path) => path !== module)
        .forEach((path) => {
          addReferenceEdge(graph.readers, path, module);
        });
    });
  return graph;
};

/**
 * @param {ReadonlyArray<ReferenceReached>} frontier @param {number} steps
 * @param {Readonly<{ distance: Map<string, number>; graph: ReferenceGraph; seen: Set<string> }>} state
 * @returns {Map<string, number>}
 */
const referenceWalk = (frontier, steps, state) => {
  const { distance, graph, seen } = state;
  const fresh = frontier.filter(
    ({ path, spreads }) =>
      !seen.has(`true:${path}`) && !seen.has(`${String(spreads)}:${path}`),
  );
  if (fresh.length === 0) return distance;
  fresh.forEach(({ path, spreads }) => {
    seen.add(`${String(spreads)}:${path}`);
    if (!distance.has(path)) distance.set(path, steps);
  });
  const next = fresh.flatMap(({ path, spreads }) => [
    ...[...(graph.importers.get(path) ?? [])]
      .filter((module) => spreads || referenceTestPattern.test(module))
      .map((module) => ({ path: module, spreads: true })),
    ...[...(graph.readers.get(path) ?? [])].map((module) => ({
      path: module,
      spreads: false,
    })),
  ]);
  return referenceWalk(next, steps + 1, state);
};

/**
 * Unindexed reference oracle for byte-for-byte parity checks.
 * @param {Readonly<{ changedPaths: ReadonlyArray<string>; read: (path: string) => string; trackedPaths: ReadonlyArray<string> }>} input
 */
const referenceRelatedTests = ({ changedPaths, read, trackedPaths }) => {
  const paths = [...new Set([...trackedPaths, ...changedPaths])];
  const changed = [...new Set(changedPaths)];
  const graph = buildReferenceGraph({ changed, paths, read });
  const distance = referenceWalk(
    changed.map((path) => ({ path, spreads: true })),
    0,
    { distance: new Map(), graph, seen: new Set() },
  );
  const builtUsers = referenceWalk(
    graph.built.map((path) => ({ path, spreads: true })),
    0,
    {
      distance: new Map(),
      graph: { ...graph, readers: new Map() },
      seen: new Set(),
    },
  );
  return [...distance]
    .filter(([path]) => referenceTestPattern.test(path))
    .map(([path, steps]) => ({
      builtCode: builtUsers.has(path) || path.includes(".integration.test."),
      distance: steps,
      path,
    }))
    .toSorted(
      (left, right) =>
        left.distance - right.distance || left.path.localeCompare(right.path),
    );
};

/** @type {Readonly<Record<string, string>>} */
const parityBaseFiles = {
  ".github/workflows/ci.yml": "name: CI\n",
  "apps/desktop/package.json": "{}",
  "apps/desktop/README.md": "# Desktop\n",
  "apps/desktop/scripts/readme.test.mjs": 'read("README.md");',
  "apps/web/package.json": "{}",
  "apps/web/src/panel.test.tsx": 'import { Panel } from "./panel";',
  "apps/web/src/panel/index.tsx": "export const Panel = 1;",
  "package.json": "{}",
  "packages/protocol/package.json": "{}",
  "packages/protocol/src/session/contract.test.ts":
    'import { c } from "./contract.js";',
  "packages/protocol/src/session/contract.ts": "export const c = 1;",
  "scripts/fixture-builder.test.mjs":
    'mkdir("packages/protocol"); glob(".github/workflows/*.yml"); read("packages/protocol/exact.json");',
  "scripts/folder-reader.mjs":
    'join(root, "packages/protocol"); join(root, "scripts");',
  "scripts/folder-reader.test.mjs": 'import "./folder-reader.mjs";',
  "scripts/glob-brace.mjs": 'glob("packages/protocol/src/**/*.{ts,tsx}");',
  "scripts/glob-brace.test.mjs": 'import "./glob-brace.mjs";',
  "scripts/glob-workflow.mjs": 'glob(".github/workflows/*.yml");',
  "scripts/glob-workflow.test.mjs": 'import "./glob-workflow.mjs";',
  "scripts/gone-consumer.test.mjs":
    'import "./gone.mjs"; read("scripts/gone.json");',
  "scripts/relative-reader.mjs": 'read("../packages/protocol/src/session");',
  "scripts/relative-reader.test.mjs": 'import "./relative-reader.mjs";',
  "services/node/package.json": "{}",
  "services/node/src/a.integration.test.ts": 'import "./core.js";',
  "services/node/src/built-helper.ts":
    'const d = "../../dist/bin/node.js"; import "./core.js";',
  "services/node/src/built.test.ts": 'import "./built-helper.js";',
  "services/node/src/core.ts": "export const core = 1;",
  "services/node/src/unit.test.ts": 'import "./core.js";',
};

/** Rich multi-package fixture exercising edits, deletions, globs, folders, test fixtures and built code. */
const parityRepository = () => {
  /** @type {Record<string, string>} */
  const files = { ...parityBaseFiles };
  Array.from({ length: 100 }, (_, index) => {
    const id = String(index);
    files[`services/node/src/mod-${id}.ts`] = 'import "./core.js";';
    files[`services/node/src/mod-${id}.test.ts`] = `import "./mod-${id}.js";`;
  });
  return files;
};

/** @type {ReadonlyArray<readonly [string, ReadonlyArray<string>]>} */
const parityDiffCases = [
  ["empty", []],
  [
    "edits",
    [
      "services/node/src/core.ts",
      "apps/web/src/panel/index.tsx",
      "apps/desktop/README.md",
      "services/node/src/unit.test.ts",
    ],
  ],
  ["deletions", ["scripts/gone.mjs", "scripts/gone.json"]],
  [
    "globs",
    [".github/workflows/ci.yml", "packages/protocol/src/session/contract.ts"],
  ],
  ["directories", ["packages/protocol/src/new-feature/index.ts"]],
  [
    "test-fixtures",
    [
      "packages/protocol/src/unmatched-by-fixture.ts",
      "packages/protocol/exact.json",
    ],
  ],
  [
    "large-120-path-diff",
    [
      ...Array.from(
        { length: 112 },
        (_, index) => `services/node/src/mod-${String(index % 100)}.ts`,
      ),
      ".github/workflows/ci.yml",
      "apps/desktop/README.md",
      "apps/web/src/panel/index.tsx",
      "packages/protocol/exact.json",
      "packages/protocol/src/session/contract.ts",
      "scripts/gone.json",
      "scripts/gone.mjs",
      "services/node/src/core.ts",
    ],
  ],
];

void test("indexed lookup matches unindexed selection, distance and builtCode byte for byte across all diff kinds and a 120-path diff", () => {
  const files = parityRepository();
  const trackedPaths = Object.keys(files);
  const read = (/** @type {string} */ path) => files[path] ?? "";
  parityDiffCases.forEach(([label, changedPaths]) => {
    const actual = relatedTests({ changedPaths, read, trackedPaths });
    const expected = referenceRelatedTests({
      changedPaths,
      read,
      trackedPaths,
    });
    assert.equal(JSON.stringify(actual), JSON.stringify(expected), label);
  });
});

/** @returns {Readonly<Record<string, string>>} */
const relatedRunFiles = () => ({
  ".github/workflows/ci.yml": "name: CI\n",
  "packages/protocol/package.json": "{}",
  "packages/protocol/src/index.ts": "export const x = 1;\n",
  "scripts/broken.mjs": "export const broken = true;\n",
  "scripts/broken.test.mjs":
    'import test from "node:test"; import "./broken.mjs"; test("fails", () => { throw new Error("boom"); });\n',
  "scripts/core.mjs": "export const ok = 1;\n",
  "scripts/core.test.mjs":
    'import assert from "node:assert/strict"; import test from "node:test"; import { ok } from "./core.mjs"; test("ok", () => { assert.equal(ok, 1); });\n',
  "scripts/fixture.test.mjs":
    'import test from "node:test"; const dir = "packages/protocol"; test("fixture folder must not trigger", () => { throw new Error(dir); });\n',
  "scripts/folder.mjs": 'export const target = "packages/protocol";\n',
  "scripts/folder.test.mjs":
    'import assert from "node:assert/strict"; import test from "node:test"; import { target } from "./folder.mjs"; test("folder", () => { assert.ok(target); });\n',
  "scripts/glob.mjs": 'export const pattern = ".github/workflows/*.yml";\n',
  "scripts/glob.test.mjs":
    'import assert from "node:assert/strict"; import test from "node:test"; import { pattern } from "./glob.mjs"; test("glob", () => { assert.ok(pattern); });\n',
  "scripts/gone.mjs": "export const gone = 1;\n",
  "scripts/gone.test.mjs":
    'import assert from "node:assert/strict"; import test from "node:test"; const path = "scripts/gone.mjs"; test("deletion", () => { assert.ok(path); });\n',
  "scripts/lib/test-environment.mjs": "export {};\n",
  "scripts/quality/known-test-failures.json": '{"entries":[]}\n',
  "scripts/quality/related-tests-reporter.mjs": readFileSync(
    join(repositoryRoot, "scripts/quality/related-tests-reporter.mjs"),
    "utf8",
  ),
});

/** Writes `files` into `root` and commits them as `main`. @param {string} root @param {Readonly<Record<string, string>>} files */
const initializeRelatedFixture = (root, files) => {
  Object.entries(files).forEach(([path, text]) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  });
  initializeFixtureRepository(root);
  runIsolatedGit({ arguments: ["branch", "-M", "main"], cwd: root });
  runIsolatedGit({ arguments: ["add", "--all"], cwd: root });
  runIsolatedGit({
    arguments: ["commit", "--quiet", "--message", "base"],
    cwd: root,
  });
};

void test("runRelatedTests preserves exit statuses across empty, missing-base, edit, deletion, glob, directory and fixture diffs", () => {
  const root = mkdtempSync(join(tmpdir(), "maia-run-related-"));
  try {
    initializeRelatedFixture(root, relatedRunFiles());
    assert.equal(runRelatedTests({ base: "main", root }), 0);
    assert.equal(runRelatedTests({ base: "missing", root }), 0);
    writeFileSync(
      join(root, "scripts/core.mjs"),
      "export const ok = 1;\n// edit\n",
    );
    writeFileSync(join(root, ".github/workflows/ci.yml"), "name: CI\n# edit\n");
    writeFileSync(
      join(root, "packages/protocol/src/index.ts"),
      "export const x = 2;\n",
    );
    rmSync(join(root, "scripts/gone.mjs"));
    assert.equal(runRelatedTests({ base: "main", root }), 0);
    writeFileSync(
      join(root, "scripts/broken.mjs"),
      "export const broken = false;\n",
    );
    assert.equal(runRelatedTests({ base: "main", root }), 1);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
