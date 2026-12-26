import assert from "node:assert/strict";
import test from "node:test";

import {
  checkPathReferences,
  isRewritten,
  isScanned,
  referencesIn,
} from "./path-references.mjs";

const tracked = [
  "services/node/src/pairing/store.ts",
  "services/node/src/pairing/store.test.ts",
  "services/node/package.json",
  "services/node/tsconfig.build.json",
  "turbo.json",
  ".github/workflows/ci.yml",
];

const trackedSet = new Set(tracked);

/** @param {Readonly<Record<string, string>>} texts */
const check = (texts) =>
  checkPathReferences({
    files: [
      ...tracked,
      ...Object.keys(texts).filter((file) => !trackedSet.has(file)),
    ],
    read: (file) => texts[file] ?? "",
  });

void test("a path, a folder and a glob that name tracked files pass", () => {
  assert.deepEqual(
    check({
      ".github/workflows/ci.yml":
        "run: change-scope.mjs --path 'services/node/src/pairing/**'\n",
      "services/node/package.json":
        '{ "scripts": { "one": "vitest run src/pairing/store.test.ts" } }\n',
      "services/node/tsconfig.build.json":
        '{ "exclude": ["src/**/*.test.ts", "./src/pairing"] }\n',
      "turbo.json":
        '{ "inputs": ["$TURBO_ROOT$/services/node/src/pairing/store.ts"] }\n',
    }),
    [],
  );
});

void test("a planted moved path fails, in each shape, and names the fix", () => {
  const findings = check({
    ".github/workflows/ci.yml":
      "run: change-scope.mjs --path services/node/src/pair/**\n",
    "services/node/package.json":
      '{ "scripts": { "one": "vitest run src/pair/store.test.ts" } }\n',
    "turbo.json":
      '{ "inputs": ["$TURBO_ROOT$/services/node/src/pair/store.ts"] }\n',
  });
  assert.deepEqual(findings, [
    '.github/workflows/ci.yml:1: "services/node/src/pair/**" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.',
    'services/node/package.json:1: "src/pair/store.test.ts" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.',
    'turbo.json:1: "services/node/src/pair/store.ts" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.',
  ]);
});

void test("a glob that matches nothing fails: it would silently select nothing", () => {
  assert.equal(
    check({
      "services/node/tsconfig.build.json":
        '{ "exclude": ["src/**/*.test-support.ts"] }\n',
    }).length,
    1,
  );
});

const scopeLists = "scripts/quality/change-scope-paths.json";

/** @param {Readonly<Record<string, ReadonlyArray<string>>>} lists */
const listsText = (lists) => `${JSON.stringify(lists, undefined, 2)}\n`;

void test("a change-scope list glob that matches no tracked file fails once, naming its list and line", () => {
  assert.deepEqual(
    check({
      [scopeLists]: listsText({
        cli: ["services/node/**", "services/node/src/MOVED/**"],
        native: [
          "turbo.json",
          "services/node/src/pairing/store.ts",
          "gone.toml",
        ],
      }),
    }),
    [
      `${scopeLists}:4: "services/node/src/MOVED/**" in the cli list matches no tracked file. If it moved, write its new path; if it is gone, delete the entry.`,
      `${scopeLists}:9: "gone.toml" in the native list matches no tracked file. If it moved, write its new path; if it is gone, delete the entry.`,
    ],
  );
});

void test("every change-scope list glob that matches a tracked file passes, in each shape", () => {
  assert.deepEqual(
    check({
      [scopeLists]: listsText({
        cli: [
          "services/node/**",
          "services/node/src/pairing/store{.ts,.test.ts}",
          "services/node/src/pairing/*.ts",
          ".github/workflows/ci.yml",
          scopeLists,
        ],
      }),
    }),
    [],
  );
});

void test("the change-scope lists are checked on their own, not as source path references", () => {
  assert.ok(!isScanned(scopeLists));
  assert.ok(isRewritten(scopeLists));
});

void test("comment lines are not read", () => {
  assert.deepEqual(
    check({
      "scripts/lib/a.mjs":
        "// see services/node/src/gone.ts\n * src/gone.ts\n# services/node/src/gone.ts\n",
    }),
    [],
  );
});

void test("only configuration and tooling files are read", () => {
  assert.ok(isScanned(".github/workflows/ci.yml"));
  assert.ok(isScanned("turbo.json"));
  assert.ok(isScanned("apps/web/next.config.ts"));
  assert.ok(isScanned("services/node/scripts/latency/startup-budget.mjs"));
  assert.ok(!isScanned("services/node/src/pairing/store.ts"));
  assert.ok(!isScanned("scripts/quality/gate-checks/path-references.test.mjs"));
  assert.ok(!isScanned("scripts/quality/fixtures/case.json"));
  assert.ok(!isScanned("docs/contributing/development.mdx"));
  assert.ok(!isScanned(".gitleaks.toml"));
});

void test("a workspace-relative path resolves from its workspace only", () => {
  assert.deepEqual(
    referencesIn(
      "services/node/package.json",
      '"vitest run src/a.test.ts"',
    ).map(({ path }) => path),
    ["services/node/src/a.test.ts"],
  );
  assert.deepEqual(referencesIn("turbo.json", '"src/a.ts"'), []);
});

void test("a path relative to the file's folder, a scripts path and a YAML list item are read", () => {
  assert.deepEqual(
    referencesIn(
      "apps/cli/scripts/tsconfig.json",
      '"../src/local-node/build.d.ts", "../../../scripts/lib/*.mjs"',
    ).map(({ path }) => path),
    ["apps/cli/src/local-node/build.d.ts", "scripts/lib/*.mjs"],
  );
  assert.deepEqual(
    referencesIn(
      ".github/workflows/ci.yml",
      "paths: [services/node/src/a.ts, ./scripts/fixtures/b]",
    ).map(({ path, reference }) => [path, reference]),
    [
      ["services/node/src/a.ts", "services/node/src/a.ts"],
      ["scripts/fixtures/b", "scripts/fixtures/b"],
    ],
  );
  assert.deepEqual(
    referencesIn(
      ".github/workflows/ci.yml",
      "paths: ['services/node/src/{a,b}.ts']",
    ).map(({ path }) => path),
    ["services/node/src/{a,b}.ts"],
  );
});

void test("a planted moved path fails in a subfolder's tsconfig and in a guardrail test", () => {
  assert.deepEqual(
    check({
      "apps/web/scripts/front/one-ui.test.ts":
        'const SEAM = ["src/MOVED-connection/"];\n',
      "services/node/scripts/tsconfig.json":
        '{ "include": ["../src/MOVED-release/build.d.ts"] }\n',
    }),
    [
      'apps/web/scripts/front/one-ui.test.ts:1: "src/MOVED-connection" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.',
      'services/node/scripts/tsconfig.json:1: "../src/MOVED-release/build.d.ts" matches no tracked file or folder. If it moved, write its new path; if it is gone, delete the reference.',
    ],
  );
});

void test("a workspace's own tooling tests are rewritten by a move, and only guardrail tests are checked", () => {
  assert.ok(isScanned("apps/web/scripts/front/one-ui.test.ts"));
  assert.ok(!isScanned("apps/web/scripts/product-copy/spec-boundary.test.ts"));
  assert.ok(isRewritten("apps/web/scripts/product-copy/spec-boundary.test.ts"));
  assert.ok(
    !isRewritten("scripts/quality/gate-checks/path-references.test.mjs"),
  );
});

void test("a path into an extension's folder is a source path", () => {
  assert.deepEqual(
    referencesIn(
      "docs/extensions.mdx",
      "extensions/maia/board/views/board.ts, extensions/vitest.config.mjs",
    ).map(({ path }) => path),
    ["extensions/maia/board/views/board.ts"],
  );
});

void test("a file beside an extension, or the extensions package's output and tooling, is not a source path", () => {
  assert.deepEqual(
    referencesIn(
      "turbo.json",
      [
        "extensions/maia/board",
        "extensions/maia/board.ts",
        "extensions/dist/index.js",
        "extensions/coverage/lcov.info",
        "extensions/node_modules/dep/index.js",
        "extensions/scripts/build.mjs",
      ].join(", "),
    ).map(({ path }) => path),
    ["extensions/maia/board"],
  );
});
