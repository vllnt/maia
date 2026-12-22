import assert from "node:assert/strict";
import test from "node:test";

import { readToml } from "./toml.js";

const SCHEMA_VERSION = "schema_version";

void test("reads tables, root keys, strings, numbers and booleans with their lines", () => {
  const document = readToml(
    [
      "# a comment",
      "schema_version = 1",
      "",
      "[agent] # trailing comment",
      'model = "vendor/model-1" # trailing comment',
      'quote = "a \\"b\\" \\u00e9"',
      "[flags]",
      "on = true",
      "off = false",
      "count = -12",
      "ratio = 0.75",
    ].join("\r\n"),
  );
  assert.deepEqual(document.problems, []);
  assert.deepEqual(document.value, {
    agent: { model: "vendor/model-1", quote: 'a "b" é' },
    flags: { count: -12, off: false, on: true, ratio: 0.75 },
    [SCHEMA_VERSION]: 1,
  });
  assert.deepEqual(
    [...document.entries].map(([path, { kind, line }]) => [path, kind, line]),
    [
      ["schema_version", "key", 2],
      ["agent", "table", 4],
      ["agent.model", "key", 5],
      ["agent.quote", "key", 6],
      ["flags", "table", 7],
      ["flags.on", "key", 8],
      ["flags.off", "key", 9],
      ["flags.count", "key", 10],
      ["flags.ratio", "key", 11],
    ],
  );
});

void test("an empty text and a comment-only text are empty documents", () => {
  assert.deepEqual(readToml("").value, {});
  assert.deepEqual(readToml("# nothing\n\n").problems, []);
});

void test("names the line of every value and line it does not support", () => {
  const document = readToml(
    [
      "[agent]",
      "model = vendor/model",
      "single = 'quoted'",
      "ratio = 1e3",
      "list = [1, 2]",
      "bad = 007",
      "short = .5",
      "trailing = 5.",
      'escape = "\\e"',
      "dotted.key = 1",
      "[a.b]",
      "no equals sign",
    ].join("\n"),
  );
  const unsupported =
    'the value must be a "double-quoted string", a number, true or false';
  assert.deepEqual(document.problems, [
    { line: 2, message: `agent.model: ${unsupported}` },
    { line: 3, message: `agent.single: ${unsupported}` },
    { line: 4, message: `agent.ratio: ${unsupported}` },
    { line: 5, message: `agent.list: ${unsupported}` },
    { line: 6, message: `agent.bad: ${unsupported}` },
    { line: 7, message: `agent.short: ${unsupported}` },
    { line: 8, message: `agent.trailing: ${unsupported}` },
    { line: 9, message: `agent.escape: ${unsupported}` },
    { line: 10, message: "expected a [table] header or key = value" },
    { line: 11, message: "expected a [table] header or key = value" },
    { line: 12, message: "expected a [table] header or key = value" },
  ]);
});

void test("refuses a table or key written twice and keeps the first", () => {
  const document = readToml(
    ['name = "one"', 'name = "two"', "[agent]", "[agent]", "[name]"].join("\n"),
  );
  assert.deepEqual(document.problems, [
    { line: 2, message: "name: defined twice, first on line 1" },
    { line: 4, message: "agent: defined twice, first on line 3" },
    { line: 5, message: "name: defined twice, first on line 1" },
  ]);
  assert.deepEqual(document.value, { agent: {}, name: "one" });
});

void test("a key named like an object prototype member stays an own key", () => {
  const document = readToml('[__proto__]\nconstructor = "x"\n');
  assert.deepEqual(document.problems, []);
  assert.deepEqual(Object.keys(document.value), ["__proto__"]);
  assert.equal(Object.getPrototypeOf(document.value), Object.prototype);
});

void test("reads a value after any run of spaces or tabs", () => {
  const spaces = " \t".repeat(1000);
  assert.deepEqual(readToml(`name =${spaces}"one"`).value, { name: "one" });
  assert.deepEqual(readToml(`count=${spaces}12`).value, { count: 12 });
});
