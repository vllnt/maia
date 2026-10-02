import assert from "node:assert/strict";
import test from "node:test";

import { describeSourceFile } from "../../source-organization/index.mjs";

import { isApplicationSource, reportAt } from "./syntax.mjs";
import { syntaxRule } from "./syntax-rule.mjs";

const rule = syntaxRule({
  applies: isApplicationSource,
  description: "Fixture rule.",
  exempts: (file, messageId) =>
    file === "packages/x/src/exempt.ts" && messageId === "first",
  inspect: ({ tree }) =>
    tree.statements.flatMap((statement, index) => [
      reportAt(tree, statement, index === 0 ? "first" : "other"),
    ]),
  messages: { first: "First.", other: "Other." },
  name: "fixture",
});

/** @param {string} file @param {string} text */
const check = (file, text) => {
  const source = describeSourceFile(`/fixture/${file}`);
  if (!source) throw new Error(file);
  return rule.check({
    fileSystem: { readDirectory: () => [], stat: () => "file" },
    source,
    text,
  });
};

void test("one violation per file, keyed by its repository path and counted per report", () => {
  assert.deepEqual(
    check("packages/x/src/a.ts", "a();\nb();\nc();\n").map(
      ({ count, key, suppressible }) => ({ count, key, suppressible }),
    ),
    [{ count: 3, key: "packages/x/src/a.ts", suppressible: true }],
  );
  assert.deepEqual(check("packages/x/src/a.ts", ""), []);
});

void test("files outside the rule's scope and exempt reports produce nothing", () => {
  assert.deepEqual(check("packages/x/src/a.test.ts", "a();\n"), []);
  assert.deepEqual(
    check("packages/x/src/exempt.ts", "a();\nb();\n").map(({ count }) => count),
    [1],
  );
});
