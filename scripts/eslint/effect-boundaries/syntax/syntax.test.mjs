import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import process from "node:process";
import test from "node:test";
import { URL } from "node:url";

import ts from "typescript";

import { describeSourceFile } from "../../source-organization/index.mjs";

import {
  bindingScopes,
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

void test("a source root is traversed once and its list cannot be changed", () => {
  const tree = parseSyntax("/fixture/reused.ts", "run(value);");
  let traversals = 0;
  const root = new Proxy(tree, {
    get(target, key, receiver) {
      if (key === "statements") traversals += 1;
      return /** @type {unknown} */ (Reflect.get(target, key, receiver));
    },
  });

  const nodes = nodesOf(root);
  const repeated = nodesOf(root);
  assert.equal(traversals, 1);
  assert.equal(repeated, nodes);
  assert.ok(Object.isFrozen(nodes));
});

void test("roots and nested subtrees each enumerate descendants in depth-first order", () => {
  const tree = parseSyntax("/fixture/order.ts", "run(one(two), three);");
  const [statement] = tree.statements;
  assert.ok(statement && ts.isExpressionStatement(statement));
  const outer = statement.expression;
  assert.ok(ts.isCallExpression(outer));
  const [inner] = outer.arguments;
  assert.ok(inner && ts.isCallExpression(inner));
  const textOf = (/** @type {ts.Node} */ node) => node.getText(tree);

  const nested = nodesOf(inner);
  const root = nodesOf(tree);
  assert.deepEqual(root.map(textOf), [
    "run(one(two), three);",
    "run(one(two), three)",
    "run",
    "one(two)",
    "one",
    "two",
    "three",
    "",
  ]);
  assert.deepEqual(nodesOf(outer), root.slice(2, 7));
  assert.deepEqual(nested.map(textOf), ["one", "two"]);
  assert.notEqual(nodesOf(inner), nested);
  assert.deepEqual(nodesOf(inner), nested);
  assert.equal(nodesOf(tree), root);
});

void test("distinct and edited roots with the same filename get fresh lists", () => {
  const file = "/fixture/edit.ts";
  const text = "before();";
  const original = parseSyntax(file, text);
  const first = nodesOf(original);
  const distinct = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
  );
  const edited = parseSyntax(file, "after();");

  assert.notEqual(nodesOf(distinct), first);
  assert.equal(nodesOf(distinct)[0]?.parent, distinct);
  assert.equal(nodesOf(edited)[0]?.getText(), "after();");
  assert.equal(nodesOf(original)[0]?.getText(), "before();");
  assert.equal(nodesOf(original), first);
});

void test("an old source root can be collected after parsing an edit", () => {
  const syntax = new URL("syntax.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--expose-gc",
      "--input-type=module",
      "--eval",
      `
      import assert from "node:assert/strict";
      import { setImmediate } from "node:timers/promises";
      import { nodesOf, parseSyntax } from ${JSON.stringify(syntax)};

      const root = new WeakRef(parseSyntax("edit.ts", "before();"));
      nodesOf(root.deref());
      parseSyntax("edit.ts", "after();");
      // WeakRef keeps its target alive until the current job ends.
      await setImmediate();
      globalThis.gc();
      assert.ok(root.deref() === undefined, "The cache retained the old root");
    `,
    ],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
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

void test("imports record their module and imported name", () => {
  const tree = parseSyntax(
    "/fixture/b.ts",
    'import fs, { readFile as read, type Stats } from "node:fs";\nimport * as crypto from "node:crypto";\n',
  );
  assert.deepEqual(Object.fromEntries(importBindings(tree)), {
    crypto: { imported: "*", module: "node:crypto", typeOnly: false },
    fs: { imported: "default", module: "node:fs", typeOnly: false },
    read: { imported: "readFile", module: "node:fs", typeOnly: false },
    ["Stats"]: { imported: "Stats", module: "node:fs", typeOnly: true },
  });
});

/** The global-read verdict of every identifier with the given text. @param {string} text @param {string} name */
const globalReads = (text, name) => {
  const tree = parseSyntax("/fixture/scopes.tsx", text);
  const scopes = bindingScopes(tree);
  return nodesOf(tree)
    .filter((node) => ts.isIdentifier(node) && node.text === name)
    .map((node) => readsGlobal(/** @type {ts.Identifier} */ (node), scopes));
};

void test("a binding shadows a global only inside the scopes that declare it", () => {
  assert.deepEqual(
    globalReads(
      `const inject = (fetch: () => void) => fetch();
fetch("global");
function local() { const fetch = () => 1; return fetch(); }
for (const fetch of []) fetch;
try {} catch (fetch) { fetch; }
fetch("again");
`,
      "fetch",
    ),
    [false, false, true, false, false, false, false, false, false, true],
  );
  assert.deepEqual(
    globalReads('import { fetch } from "./fetch.js";\nfetch();\n', "fetch"),
    [false, false],
  );
});

void test("names, keys, labels and types are not reads; shorthand values are", () => {
  assert.deepEqual(
    globalReads(
      `const view = <Loader fetch={load} />;
const object = { fetch: 1, get fetch2() { return 1; }, fetch };
fetch: for (;;) break fetch;
type Fetch = typeof fetch;
client.fetch();
`,
      "fetch",
    ),
    [false, false, true, false, false, false, false],
  );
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
  assert.equal(isTestSource(source("packages/x/src/a/b.spec.ts")), true);
  assert.equal(isTestSource(source("packages/x/src/a/testing/f.ts")), true);
  assert.equal(isTestSource(source("packages/x/src/a/b.ts")), false);
});

void test("an extension's folder splits into application and test sources too", () => {
  assert.equal(
    isApplicationSource(source("extensions/maia/board/views/board.ts")),
    true,
  );
  assert.equal(
    isTestSource(source("extensions/maia/board/views/board.test.ts")),
    true,
  );
  assert.equal(
    isApplicationSource(source("extensions/maia/board/extension.d.ts")),
    false,
  );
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
