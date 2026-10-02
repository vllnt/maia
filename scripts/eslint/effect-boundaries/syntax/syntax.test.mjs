import assert from "node:assert/strict";
import test from "node:test";

import ts from "typescript";

import { describeSourceFile } from "../../source-organization/index.mjs";

import {
  declaredNames,
  functionName,
  importBindings,
  isApplicationSource,
  isOwnedModule,
  isTestSource,
  nodesOf,
  parseSyntax,
  readsGlobal,
  reportAt,
} from "./syntax.mjs";

/** @param {string} file */
const source = (file) => {
  const described = describeSourceFile(`/fixture/${file}`);
  if (!described) throw new Error(file);
  return described;
};

void test("one parse serves every rule on the same text, with JSX for .tsx", () => {
  const text = "export const view = <div>{value}</div>;\n";
  const tree = parseSyntax("/fixture/view.tsx", text);
  assert.equal(parseSyntax("/fixture/view.tsx", text), tree);
  assert.notEqual(parseSyntax("/fixture/view.tsx", `${text}\n`), tree);
  assert.equal(
    nodesOf(tree).some((node) => ts.isJsxElement(node)),
    true,
  );
});

void test("reports carry ESLint's one-based lines and zero-based columns", () => {
  const tree = parseSyntax("/fixture/a.ts", "const a = 1;\n  value();\n");
  const call = nodesOf(tree).find((node) => ts.isCallExpression(node));
  assert.ok(call);
  assert.deepEqual(
    reportAt(tree, call, { data: { name: "value" }, messageId: "id" }),
    {
      data: { name: "value" },
      loc: { end: { column: 9, line: 2 }, start: { column: 2, line: 2 } },
      messageId: "id",
    },
  );
});

void test("imports, declarations and global reads", () => {
  const tree = parseSyntax(
    "/fixture/b.ts",
    `import fs, { readFile as read, type Stats } from "node:fs";
import * as crypto from "node:crypto";
const local = 1;
function named(parameter: number) { return parameter; }
fetch(local);
`,
  );
  assert.deepEqual(Object.fromEntries(importBindings(tree)), {
    crypto: { imported: "*", module: "node:crypto", typeOnly: false },
    fs: { imported: "default", module: "node:fs", typeOnly: false },
    read: { imported: "readFile", module: "node:fs", typeOnly: false },
    ["Stats"]: { imported: "Stats", module: "node:fs", typeOnly: true },
  });
  const declared = declaredNames(tree);
  ["fs", "read", "crypto", "local", "named", "parameter"].forEach((name) => {
    assert.ok(declared.has(name), name);
  });
  const fetchCall = nodesOf(tree).find(
    (node) => ts.isIdentifier(node) && node.text === "fetch",
  );
  assert.ok(fetchCall && ts.isIdentifier(fetchCall));
  assert.equal(readsGlobal(fetchCall, declared), true);
  assert.equal(readsGlobal(fetchCall, new Set(["fetch"])), false);
});

void test("functions are known by their own name or their binding", () => {
  const tree = parseSyntax(
    "/fixture/c.ts",
    "function a() {}\nconst b = () => 1;\nconst o = { c: function () {} };\n",
  );
  assert.deepEqual(
    nodesOf(tree)
      .filter((node) => ts.isFunctionLike(node))
      .map(functionName),
    ["a", "b", "c"],
  );
});

void test("application and test sources split one workspace src tree", () => {
  assert.equal(isApplicationSource(source("packages/x/src/a/b.ts")), true);
  assert.equal(
    isApplicationSource(source("packages/x/src/a/b.test.ts")),
    false,
  );
  assert.equal(
    isApplicationSource(source("packages/x/src/a/testing/f.ts")),
    false,
  );
  assert.equal(isApplicationSource(source("packages/x/src/a/b.d.ts")), false);
  assert.equal(isApplicationSource(source("apps/site/lib/a.ts")), false);
  assert.equal(isTestSource(source("packages/x/src/a/b.spec.ts")), true);
  assert.equal(isTestSource(source("packages/x/src/a/testing/f.ts")), true);
  assert.equal(isTestSource(source("packages/x/src/a/b.ts")), false);
  assert.equal(isTestSource(source("apps/site/lib/a.test.ts")), false);
});

void test("owned modules are relative, @/ aliases or Maia workspaces", () => {
  ["./a.js", "../b", "@/lib/c", "@maiaos/sdk"].forEach((specifier) => {
    assert.equal(isOwnedModule(specifier), true, specifier);
  });
  ["effect", "@effect/vitest", "node:fs", "ws", "@maiaosx/a"].forEach(
    (specifier) => {
      assert.equal(isOwnedModule(specifier), false, specifier);
    },
  );
});
