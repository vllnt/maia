import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { ESLint } from "eslint";

import { repositoryRoot } from "../../dev/environment.mjs";

import { exportOnly, sourceLocation, sourceOrganization } from "./rules.mjs";

/** @param {string} root @param {string} file @param {string} [content] */
const put = (root, file, content = "export const value = 1;\n") => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
};

/** @param {string} cwd @param {string} [config] */
const lint = (cwd, config) => {
  if (config !== undefined)
    put(
      cwd,
      "tsconfig.json",
      JSON.stringify({
        compilerOptions: { allowJs: true, jsx: "preserve" },
        include: ["**/*.ts", "**/*.tsx", "**/*.js"],
      }),
    );
  return new ESLint({
    cwd,
    overrideConfig:
      config === undefined
        ? [sourceOrganization]
        : [
            {
              languageOptions: {
                parserOptions: {
                  project: false,
                  projectService: true,
                  tsconfigRootDir: cwd,
                },
              },
            },
          ],
    overrideConfigFile: config ?? true,
  });
};

/** @param {ESLint} eslint @param {string} path */
const messages = async (eslint, path) => {
  if (await eslint.isPathIgnored(path))
    throw new Error("ESLint fixture was ignored.");
  const results = await eslint.lintFiles([path]);
  const [result] = results;
  if (results.length !== 1 || result === undefined)
    throw new Error("ESLint fixture was not linted exactly once.");
  if (result.messages.some((message) => message.fatal))
    throw new Error("ESLint fixture has a fatal parsing error.");
  return result.messages
    .filter((message) => message.ruleId === "maia-source/layout")
    .map((message) => {
      assert.equal(message.severity, 2);
      return message.messageId;
    });
};

void test("fixture helper rejects ignored and malformed sources", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-fixture-"));
  try {
    const eslint = lint(root, join(repositoryRoot, "eslint.config.mjs"));
    const ignored = put(root, "packages/example/dist/ignored.ts");
    await assert.rejects(messages(eslint, ignored), /ignored|linted/u);
    const malformed = put(
      root,
      "packages/example/src/orders/broken.js",
      "export const broken = ;\n",
    );
    await assert.rejects(messages(eslint, malformed), /fatal|parsing/u);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("architecture config is additive, with no ignores, language or shared-rule overrides", () => {
  assert.deepEqual(Object.keys(sourceOrganization).sort(), [
    "files",
    "plugins",
    "rules",
  ]);
  assert.deepEqual(sourceOrganization.rules, {
    ["maia-source/layout"]: "error",
  });
  assert.deepEqual(Object.keys(sourceOrganization.plugins ?? {}), [
    "maia-source",
  ]);
});

void test("normalizes Windows and absolute workspace paths without matching unrelated paths", () => {
  assert.deepEqual(
    sourceLocation("C:\\repo\\packages\\sdk\\src\\scope\\index.ts"),
    {
      file: "scope/index.ts",
      workspace: "packages/sdk",
    },
  );
  assert.deepEqual(sourceLocation("/repo/apps/site/lib/catalog.ts"), {
    file: "lib/catalog.ts",
    workspace: "apps/site",
  });
  assert.equal(sourceLocation("/repo/vendor/src/value.ts"), undefined);
});

void test("indexes accept explicit value and type re-exports, not executable or wildcard statements", () => {
  [
    'export { value } from "./value.js";',
    'export type { Value } from "./value.js";',
    "// Empty public surface\n",
  ].forEach((text) => {
    assert.equal(exportOnly(text, "index.ts"), true, text);
  });
  [
    'export * from "./value.js";',
    'export * as values from "./value.js";',
    'import "./init.js";',
    "export const value = 1;",
    "export { value };",
    "export {};",
    "initialize();",
  ].forEach((text) => {
    assert.equal(exportOnly(text, "index.ts"), false, text);
  });
});

void test("isolated on-disk regression: layout fails with rule and passes without it", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-"));
  try {
    const file = put(root, "packages/example/src/value.js");
    assert.deepEqual(await messages(lint(root), file), [
      "flat",
      "entry",
      "tests",
    ]);
    const baseline = new ESLint({ cwd: root, overrideConfigFile: true });
    assert.deepEqual(await messages(baseline, file), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} root @param {ESLint} eslint */
const checkScopes = async (root, eslint) => {
  const file = put(root, "packages/example/src/orders/read.js");
  put(
    root,
    "packages/example/src/orders/index.ts",
    'export { value } from "./read.js";',
  );
  put(root, "packages/example/src/orders/child/read.test.js");
  assert.deepEqual(await messages(eslint, file), ["tests"]);
  put(root, "packages/example/src/orders/read.test.js");
  assert.deepEqual(await messages(eslint, file), []);
  const generic = put(root, "packages/example/src/orders/utils/value.test.js");
  assert.deepEqual(await messages(eslint, generic), ["generic", "orphan"]);
  const bucket = put(
    root,
    "packages/example/src/orders/__tests__/value.test.js",
  );
  assert.deepEqual(await messages(eslint, bucket), ["generic", "orphan"]);
};

void test("detached test-only directories fail while sibling scope tests pass", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-orphan-"));
  try {
    const eslint = lint(root);
    const file = put(root, "packages/example/src/orders/checks/read.test.js");
    put(root, "packages/example/src/orders/read.js");
    assert.deepEqual(await messages(eslint, file), ["orphan"]);
    put(root, "packages/example/src/orders/checks/read.js");
    assert.deepEqual(await messages(eslint, file), []);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

void test("tests are directly colocated, generic directories are rejected at every depth", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-"));
  try {
    await checkScopes(root, lint(root));
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

/** @param {string} cwd @param {ESLint} eslint */
const checkPublicSurface = async (cwd, eslint) => {
  await Promise.all(
    [
      "export const value = 1;",
      'export * from "./orders/read.js";',
      'import "./orders/read.js";',
    ].map(async (content, index) => {
      const file = put(cwd, `src/public-${String(index)}/index.ts`, content);
      assert.deepEqual(await messages(eslint, file), ["exports"]);
    }),
  );
  put(cwd, "src/index.ts", "// Public entry\n");
  assert.deepEqual(await messages(eslint, put(cwd, "src/index.test.ts")), []);
  assert.deepEqual(await messages(eslint, put(cwd, "src/read.test.ts")), [
    "flat",
  ]);
};

/** @param {string} config @param {string} workspace */
const checkActualConfig = async (config, workspace) => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-config-"));
  const cwd = join(root, workspace);
  mkdirSync(cwd, { recursive: true });
  try {
    const eslint = lint(cwd, join(repositoryRoot, config));
    const file = put(cwd, "src/orders/read.ts");
    assert.deepEqual(await messages(eslint, file), ["entry", "tests"]);
    put(cwd, "src/orders/index.ts", 'export { value } from "./read.js";');
    put(cwd, "src/orders/read.test.ts");
    assert.deepEqual(await messages(eslint, file), []);
    await checkPublicSurface(cwd, eslint);
    assert.equal(await eslint.isPathIgnored(put(cwd, "dist/value.ts")), true);
    assert.equal(await eslint.isPathIgnored(file), false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("root config loads from a package cwd and enforces TypeScript source", async () => {
  await checkActualConfig("eslint.config.mjs", "packages/example");
});
void test("client config loads from package cwd and enforces TypeScript source", async () => {
  await checkActualConfig("apps/client/eslint.config.mjs", "apps/client");
});
void test("site config loads from package cwd and enforces TypeScript source", async () => {
  await checkActualConfig("apps/site/eslint.config.mjs", "apps/site");
});

const exemptEntries = [
  "apps/client/src/app/index.tsx",
  "apps/client/src/app/_layout.tsx",
  "apps/client/src/app/+not-found.tsx",
  "apps/client/src/app/account/index.tsx",
  "apps/client/src/app/common/_layout.tsx",
  "apps/site/app/docs/page.tsx",
  "apps/site/app/common/page.tsx",
  "apps/site/app/llms.txt/route.ts",
  "packages/example/src/bin/main.ts",
  "packages/example/src/testing/fixture.ts",
  "packages/example/src/interaction/testing/fixture.ts",
];

/** @param {string} root @param {ESLint} eslint */
const checkFrameworkEntries = async (root, eslint) => {
  await Promise.all(
    exemptEntries.map(async (file) => {
      assert.deepEqual(await messages(eslint, put(root, file)), [], file);
    }),
  );
  /** @type {ReadonlyArray<readonly [string, readonly string[]]>} */
  const adjacent = [
    ["apps/client/src/app/helper.ts", ["entry", "tests"]],
    ["apps/site/app/docs/helper.ts", ["entry", "tests"]],
    ["packages/example/src/testing/child/fixture.ts", ["entry", "tests"]],
    ["apps/client/src/app/common/helper.ts", ["generic", "entry", "tests"]],
    ["apps/site/app/common/helper.ts", ["generic", "entry", "tests"]],
  ];
  await Promise.all(
    adjacent.map(async ([file, expected]) => {
      assert.deepEqual(await messages(eslint, put(root, file)), expected, file);
    }),
  );
};

/** @param {{ config: string; workspace: string; entry: string; helper: string; expected: string[] }} input */
const checkFrameworkConfig = async (input) => {
  const root = mkdtempSync(join(tmpdir(), "maia-framework-config-"));
  const cwd = join(root, input.workspace);
  mkdirSync(cwd, { recursive: true });
  try {
    const eslint = lint(cwd, join(repositoryRoot, input.config));
    assert.deepEqual(await messages(eslint, put(cwd, input.entry)), []);
    assert.deepEqual(
      await messages(eslint, put(cwd, input.helper)),
      input.expected,
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
};

void test("client and site configs admit only exact framework route files", async () => {
  await checkFrameworkConfig({
    config: "apps/client/eslint.config.mjs",
    entry: "src/app/account/index.tsx",
    expected: ["entry", "tests"],
    helper: "src/app/account/helper.ts",
    workspace: "apps/client",
  });
  await checkFrameworkConfig({
    config: "apps/site/eslint.config.mjs",
    entry: "app/common/page.tsx",
    expected: ["generic", "entry", "tests"],
    helper: "app/common/helper.ts",
    workspace: "apps/site",
  });
});

void test("framework and direct bin/testing exceptions do not exempt adjacent helpers", async () => {
  const root = mkdtempSync(join(tmpdir(), "maia-layout-"));
  try {
    await checkFrameworkEntries(
      root,
      lint(root, join(repositoryRoot, "eslint.config.mjs")),
    );
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
