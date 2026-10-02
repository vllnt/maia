import assert from "node:assert/strict";
import test from "node:test";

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
