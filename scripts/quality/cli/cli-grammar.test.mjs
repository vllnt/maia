import assert from "node:assert/strict";
import test from "node:test";

import { repositoryRoot } from "../../dev/environment.mjs";

import {
  checkCliGrammar,
  CONCEPTS,
  parseTreeUsages,
  readTreeUsages,
} from "./cli-grammar.mjs";

/** @param {string} usage */
const check = (usage) => checkCliGrammar([{ usage, where: "tree.ts:1" }]);

void test("the command tree follows the grammar", () => {
  const usages = readTreeUsages(repositoryRoot);
  assert.ok(usages.length > 100, `${String(usages.length)} usages read`);
  assert.deepEqual(checkCliGrammar(usages), []);
});

void test("a second spelling of a concept fails naming both spellings", () => {
  CONCEPTS.forEach(({ canonical, concept, synonyms }) => {
    synonyms.forEach((synonym) => {
      assert.deepEqual(check(`thing create ${synonym} <value>`), [
        `tree.ts:1: [concept-spelling] maia thing create: "${synonym}" and "${canonical}" both name ${concept}; spell it "${canonical}", or list "${synonym}" beside "${canonical}" in this usage as a documented alias`,
      ]);
    });
  });
});

void test("a usage that lists the other spelling beside the canonical one passes", () => {
  assert.deepEqual(
    check("thing create [--harness <id> | --executor <id>]"),
    [],
  );
  assert.deepEqual(check("thing create --harness <id> [--text <text>]"), []);
});

void test("a concept has one canonical option and no repeated synonym", () => {
  const options = CONCEPTS.flatMap(({ canonical, synonyms }) => [
    canonical,
    ...synonyms,
  ]);
  assert.equal(new Set(options).size, options.length);
});

void test("a multi-letter short flag fails and a one-letter short flag passes", () => {
  assert.deepEqual(check("agent [-ne] [-e|--extension <path>]"), [
    `tree.ts:1: [short-flag] maia agent: "-ne" is a multi-letter short flag; a short flag is one letter, so spell the option as a long "--<name>"`,
  ]);
  assert.deepEqual(
    check("agent [-e|--extension <path>] [--no-extensions]"),
    [],
  );
});

void test("a long option is lowercase kebab-case", () => {
  assert.deepEqual(check("thing run --commandId <id>"), [
    `tree.ts:1: [flag-case] maia thing run: "--commandId" is not lowercase kebab-case; spell it "--command-id"`,
  ]);
  assert.equal(check("thing run --command_id <id>").length, 1);
  assert.equal(check("thing run --Command-Id <id>").length, 1);
  assert.deepEqual(
    check("thing run --command-id <id> [--max-sessions <1..64>]"),
    [],
  );
});

void test("an option that reads standard input ends in -stdin", () => {
  assert.deepEqual(check("thing send --prompt-stdin"), []);
  assert.deepEqual(check("thing send --stdin-prompt"), [
    `tree.ts:1: [stdin-suffix] maia thing send: "--stdin-prompt" reads standard input without the "-stdin" suffix; spell it "--<input>-stdin", as in "--prompt-stdin"`,
  ]);
  assert.equal(check("thing send --from-stdin-file").length, 1);
});

void test("the words of a value placeholder are not options", () => {
  assert.deepEqual(
    check("thing show <id|claude:<id>> [--text <the --executor text>]"),
    [],
  );
});

void test("a template row reads the string constants of its file", () => {
  const source = [
    'const SPEC = "--harness <id> [--text <text>]";',
    "export const rows = [",
    "  [`thing create ${SPEC}`, 0, [], 'Create.'],",
    '  ["thing show <id>", 1, [], "Show."],',
    "  [`thing drop ${OTHER}`, 0, [], 'Drop.'],",
    "];",
  ].join("\n");
  assert.deepEqual(parseTreeUsages("tree.ts", source), [
    {
      usage: "thing create --harness <id> [--text <text>]",
      where: "tree.ts:3",
    },
    { usage: "thing show <id>", where: "tree.ts:4" },
    { usage: "thing drop ${OTHER}", where: "tree.ts:5" },
  ]);
  assert.match(
    check("thing drop ${OTHER}").join("\n"),
    /\[unreadable\] maia thing drop: the usage holds an expression/u,
  );
});
