import assert from "node:assert/strict";
import test from "node:test";

import { foldersOf } from "../../../quality/gate-checks/path-references.mjs";
import { planMove } from "../move.mjs";

import { resolveSpecifier, rewriteImports } from "./imports.mjs";

const files = [
  "src/a/one.ts",
  "src/a/two.tsx",
  "src/a/index.ts",
  "src/b/three.ts",
  "src/b/data.json",
  "src/c/four.mts",
];
const tree = { files: new Set(files), folders: foldersOf(files) };

void test("a specifier resolves the way TypeScript and Node resolve it", () => {
  assert.deepEqual(resolveSpecifier("src/b/three.ts", "../a/one.js", tree), {
    form: { extension: ".js", form: "compiled" },
    target: "src/a/one.ts",
  });
  assert.deepEqual(resolveSpecifier("src/b/three.ts", "../a/two", tree), {
    form: { form: "bare" },
    target: "src/a/two.tsx",
  });
  assert.deepEqual(resolveSpecifier("src/b/three.ts", "../a", tree), {
    form: { form: "index" },
    target: "src/a/index.ts",
  });
  assert.deepEqual(resolveSpecifier("src/b/three.ts", "./data.json", tree), {
    form: { form: "exact" },
    target: "src/b/data.json",
  });
  assert.deepEqual(resolveSpecifier("src/b/three.ts", "../c/four.mjs", tree), {
    form: { extension: ".mjs", form: "compiled" },
    target: "src/c/four.mts",
  });
  assert.equal(
    resolveSpecifier("src/b/three.ts", "./missing.js", tree),
    undefined,
  );
});

/**
 * Rewrites one file of `tracked` for a plan.
 * @param {Readonly<{ plan: import("../plan.mjs").Plan; tracked: ReadonlyArray<string> }>} setup
 * @param {string} file @param {ReadonlyArray<string>} lines
 */
const rewrite = ({ plan, tracked }, file, lines) => {
  const { errors, move } = planMove(plan, tracked);
  assert.deepEqual(errors, []);
  return rewriteImports({ file, move, text: lines.join("\n") });
};

const deeper = {
  moves: [
    { from: "src/a/one.ts", to: "src/p/one.ts" },
    { from: "src/b/three.ts", to: "src/x/y/three.ts" },
  ],
};

const everyKind = [
  'import { one } from "../a/one.js";',
  'export * from "../a/two";',
  'import "../a/two.js";',
  'import { a } from "../a";',
  'const data = await import("./data.json");',
  'vi.mock("../a/one.js");',
  'vi.mock(import("../a/one.js"));',
  'const url = new URL("../c/four.mjs", import.meta.url);',
  'const folder = new URL("./", import.meta.url);',
  'type T = import("../a/two.js").T;',
  'import "fs";',
];

void test("a file moved one folder deeper rewrites every kind of specifier, in its form", () => {
  const result = rewrite(
    { plan: deeper, tracked: files },
    "src/b/three.ts",
    everyKind,
  );
  assert.deepEqual(result, {
    changed: 10,
    notices: [],
    text: [
      'import { one } from "../../p/one.js";',
      'export * from "../../a/two";',
      'import "../../a/two.js";',
      'import { a } from "../../a";',
      'const data = await import("../../b/data.json");',
      'vi.mock("../../p/one.js");',
      'vi.mock(import("../../p/one.js"));',
      'const url = new URL("../../c/four.mjs", import.meta.url);',
      'const folder = new URL("../../b/", import.meta.url);',
      'type T = import("../../a/two.js").T;',
      'import "fs";',
    ].join("\n"),
    unresolved: [],
  });
});

void test("text that only looks like an import is never rewritten", () => {
  const lines = [
    "const fixture = \"import './data.json';\\n\";",
    'const template = `import "./data.json";`;',
    '// import { one } from "../a/one.js";',
    "const name = '../a/one.js';",
  ];
  assert.deepEqual(
    rewrite({ plan: deeper, tracked: files }, "src/b/three.ts", lines),
    {
      changed: 0,
      notices: [],
      text: lines.join("\n"),
      unresolved: [],
    },
  );
});

void test("an importer's specifiers follow the files it imports", () => {
  assert.equal(
    rewrite({ plan: deeper, tracked: files }, "src/a/two.tsx", [
      "import { one } from './one.js';",
      "import three = require('../b/three');",
    ]).text,
    "import { one } from '../p/one.js';\nimport three = require('../x/y/three');",
  );
});

void test("a chain of moves rewrites each specifier once, to its final target", () => {
  const chain = {
    moves: [
      { from: "src/a/one.ts", to: "src/a/two.tsx" },
      { from: "src/a/two.tsx", to: "src/a/five.tsx" },
    ],
  };
  assert.equal(
    rewrite({ plan: chain, tracked: files }, "src/b/three.ts", [
      'import "../a/one.js";',
      'import "../a/two.js";',
    ]).text,
    'import "../a/two.js";\nimport "../a/five.js";',
  );
});

void test("a moving file's unresolved import and a renamed index are problems, an untracked URL a notice", () => {
  const result = rewrite(
    {
      plan: {
        moves: [
          { from: "src/a/index.ts", to: "src/q/main.ts" },
          { from: "src/b/three.ts", to: "src/x/three.ts" },
        ],
      },
      tracked: files,
    },
    "src/b/three.ts",
    [
      'import "./generated.js";',
      'import { a } from "../a";',
      'const beside = new URL("./bundle-sibling.mjs", import.meta.url);',
    ],
  );
  assert.deepEqual(result.unresolved, [
    "src/b/three.ts:1: ./generated.js",
    "src/b/three.ts:2: ../a (its index file is renamed)",
  ]);
  assert.deepEqual(result.notices, [
    "src/b/three.ts:3: ./bundle-sibling.mjs names no tracked path; left as written, check it after the move",
  ]);
});

void test("a folder no file is left in is reported; one that keeps a file stays", () => {
  const folderFiles = ["src/a/one.ts", "src/a/two.ts", "src/b/three.ts"];
  const emptied = {
    moves: [
      { from: "src/a/one.ts", to: "src/p/one.ts" },
      { from: "src/a/two.ts", to: "src/q/two.ts" },
    ],
  };
  assert.deepEqual(
    rewrite({ plan: emptied, tracked: folderFiles }, "src/b/three.ts", [
      'const path = new URL("../a/", import.meta.url);',
    ]).unresolved,
    ["src/b/three.ts:1: ../a/ (no file is left in that folder)"],
  );
  const text = 'const root = new URL("../a/", import.meta.url);';
  assert.equal(
    rewrite(
      {
        plan: { moves: [{ from: "src/a/one.ts", to: "src/p/one.ts" }] },
        tracked: folderFiles,
      },
      "src/b/three.ts",
      [text],
    ).text,
    text,
  );
});

const nodeFiles = [
  "services/node/src/session/create.ts",
  "services/node/src/session/create.test.ts",
  "services/node/src/session/session-store.ts",
  "services/node/src/storage/schema/migrations.ts",
  "services/node/src/other/x.ts",
  "services/node/src/fixtures/case.json",
];
const scopeMove = {
  moves: [
    { from: "services/node/src/session", to: "services/node/src/work/session" },
    {
      from: "services/node/src/session/session-store.ts",
      to: "services/node/src/work/session/store.ts",
    },
  ],
  testSubfolder: "test",
};

const testPaths = [
  'import { create } from "./create.js";',
  'import { store } from "./session-store.js";',
  'import { x } from "../other/x.js";',
  'const here = new URL(".", import.meta.url);',
  'const cli = new URL("../../dist/cli.mjs", import.meta.url);',
  'const schema = new URL("../../dist/storage/schema/migrations.js", import.meta.url);',
  'const root = join(import.meta.dirname, "..", "..");',
  'const data = resolve(import.meta.dirname, "../fixtures/case.json");',
  "const folder = import.meta.dirname;",
];

void test("a test moved into its scope's test subfolder rewrites its paths one folder up", () => {
  const result = rewrite(
    { plan: scopeMove, tracked: nodeFiles },
    "services/node/src/session/create.test.ts",
    testPaths,
  );
  assert.deepEqual(result, {
    changed: 8,
    notices: [
      "services/node/src/session/create.test.ts:9: an import.meta path the codemod cannot follow; check it after the move",
    ],
    text: [
      'import { create } from "../create.js";',
      'import { store } from "../store.js";',
      'import { x } from "../../../other/x.js";',
      'const here = new URL("..", import.meta.url);',
      'const cli = new URL("../../../../dist/cli.mjs", import.meta.url);',
      'const schema = new URL("../../../../dist/storage/schema/migrations.js", import.meta.url);',
      'const root = join(import.meta.dirname, "..", "..", "..", "..");',
      'const data = resolve(import.meta.dirname, "../../../fixtures/case.json");',
      "const folder = import.meta.dirname;",
    ].join("\n"),
    unresolved: [],
  });
});

void test("a build output path follows its moved source", () => {
  assert.equal(
    rewrite(
      { plan: scopeMove, tracked: nodeFiles },
      "services/node/src/other/x.ts",
      [
        'const built = new URL("../../dist/session/session-store.js", import.meta.url);',
        'const folder = new URL("../../.test-dist/session/", import.meta.url);',
      ],
    ).text,
    'const built = new URL("../../dist/work/session/store.js", import.meta.url);\nconst folder = new URL("../../.test-dist/work/session/", import.meta.url);',
  );
});

void test("a folder that moves with renamed files and tests is one folder, not a split", () => {
  assert.deepEqual(
    rewrite(
      { plan: scopeMove, tracked: nodeFiles },
      "services/node/src/other/x.ts",
      ['const scope = new URL("../session/", import.meta.url);'],
    ),
    {
      changed: 1,
      notices: [],
      text: 'const scope = new URL("../work/session/", import.meta.url);',
      unresolved: [],
    },
  );
});
