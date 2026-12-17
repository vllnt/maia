import assert from "node:assert/strict";
import test from "node:test";

import { foldersOf } from "../../quality/path-references.mjs";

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

const moves = new Map([
  ["src/a/one.ts", "src/x/y/one.ts"],
  ["src/b/three.ts", "src/x/three.ts"],
]);

void test("a moved file's own specifiers are rewritten in the same form", () => {
  const moved = rewriteImports({
    file: "src/b/three.ts",
    map: moves,
    text: [
      'import { one } from "../a/one.js";',
      'export * from "../a/two";',
      'const data = await import("./data.json");',
      'vi.mock("../a/one.js");',
      'vi.mock(import("../a/one.js"));',
      'const url = new URL("../c/four.mjs", import.meta.url);',
      'import "fs";',
    ].join("\n"),
    tree,
  });
  assert.deepEqual(moved, {
    changed: 4,
    text: [
      'import { one } from "./y/one.js";',
      'export * from "../a/two";',
      'const data = await import("../b/data.json");',
      'vi.mock("./y/one.js");',
      'vi.mock(import("./y/one.js"));',
      'const url = new URL("../c/four.mjs", import.meta.url);',
      'import "fs";',
    ].join("\n"),
    unresolved: [],
  });
});

void test("an importer's specifiers follow the files it imports", () => {
  assert.equal(
    rewriteImports({
      file: "src/a/two.tsx",
      map: moves,
      text: "import { one } from './one.js';\nimport three = require('../b/three');\n",
      tree,
    }).text,
    "import { one } from '../x/y/one.js';\nimport three = require('../x/three');\n",
  );
});

void test("a file that does not move and imports nothing moved is left as written", () => {
  const text = 'import { one } from "./one.js";\n';
  assert.deepEqual(
    rewriteImports({ file: "src/a/two.tsx", map: new Map(), text, tree }),
    { changed: 0, text, unresolved: [] },
  );
});

void test("a moving file's unresolved import and a renamed index are reported, not guessed", () => {
  const result = rewriteImports({
    file: "src/b/three.ts",
    map: new Map([
      ["src/a/index.ts", "src/q/main.ts"],
      ["src/a/one.ts", "src/p/one.ts"],
      ["src/b/three.ts", "src/x/three.ts"],
    ]),
    text: 'import "./generated.js";\nimport { a } from "../a";\n',
    tree,
  });
  assert.deepEqual(result.unresolved, [
    "src/b/three.ts: ./generated.js",
    "src/b/three.ts: ../a (its index file is renamed)",
  ]);
});

const folderTree = {
  files: new Set(["src/a/one.ts", "src/a/two.ts", "src/b/three.ts"]),
  folders: new Set(["src", "src/a", "src/b"]),
};

void test("a folder whose files leave for different places is reported as split", () => {
  assert.deepEqual(
    rewriteImports({
      file: "src/b/three.ts",
      map: new Map([
        ["src/a/one.ts", "src/p/one.ts"],
        ["src/a/two.ts", "src/q/two.ts"],
      ]),
      text: 'const path = new URL("../a/", import.meta.url);\n',
      tree: folderTree,
    }).unresolved,
    ["src/b/three.ts: ../a/ (the move splits that folder)"],
  );
});

void test("a folder that keeps a file stays where it is", () => {
  const text = 'const root = new URL("../", import.meta.url);\n';
  assert.deepEqual(
    rewriteImports({
      file: "src/b/three.ts",
      map: new Map([["src/a/one.ts", "src/p/one.ts"]]),
      text,
      tree: folderTree,
    }),
    { changed: 0, text, unresolved: [] },
  );
});
