import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { type Expr, parseAlternation } from "./parser.js";

/** The parsed source, or `undefined` when the parser stops before its end. */
const parse = (source: string): Expr | undefined => {
  const cursor = { characters: [...source[Symbol.iterator]()], index: 0 };
  const expr = parseAlternation(cursor, 0);
  return cursor.index === cursor.characters.length ? expr : undefined;
};

/** A pattern of `depth` nested groups around one character. */
const nested = (depth: number) => `${"(".repeat(depth)}a${")".repeat(depth)}`;

describe("terminal wait pattern parser", () => {
  test("parses alternation, bounded repetition and empty groups", () => {
    const alternation = parse("a|b");
    assert.equal(alternation?.kind, "alt");
    assert.equal(
      alternation?.kind === "alt" ? alternation.items.length : undefined,
      2,
    );
    const repeated = parse("x{2,4}");
    assert.equal(repeated?.kind, "seq");
    assert.deepEqual(
      repeated?.kind === "seq" &&
        repeated.items.map((item) =>
          item.kind === "rep" ? [item.minimum, item.maximum] : item.kind,
        ),
      [[2, 4]],
    );
    assert.deepEqual(parse("()*"), { empty: true, items: [], kind: "seq" });
  });

  test("refuses lookarounds, backreferences and limits past their caps", () => {
    ["(?=a)", "(a)\\1", "a{65}", "[unclosed", "*a"].forEach((source) => {
      assert.equal(parse(source), undefined, source);
    });
    assert.notEqual(parse("a{64}"), undefined);
    assert.notEqual(parse(nested(16)), undefined);
    assert.equal(parse(nested(17)), undefined);
  });
});
