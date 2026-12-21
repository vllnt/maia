import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { type Compiler, lowerExpr, runNfa } from "./nfa.js";
import { parseAlternation } from "./parser.js";

/** Lowers a pattern the parser accepts into a fresh compiler. */
const lower = (source: string) => {
  const expr = parseAlternation(
    { characters: [...source[Symbol.iterator]()], index: 0 },
    0,
  );
  assert.ok(expr !== undefined, source);
  const compiler: Compiler = { nodes: [{ kind: "match" }], steps: 0 };
  return { compiler, start: lowerExpr(expr, 0, compiler) };
};

describe("terminal wait pattern NFA", () => {
  test("matches anywhere in the text unless an anchor pins it", () => {
    const ready = lower("ready");
    assert.ok(ready.start !== undefined);
    assert.equal(runNfa(ready.compiler.nodes, ready.start, "xx ready"), true);
    assert.equal(runNfa(ready.compiler.nodes, ready.start, "rea"), false);
    const pinned = lower("^a$");
    assert.ok(pinned.start !== undefined);
    assert.equal(runNfa(pinned.compiler.nodes, pinned.start, "a"), true);
    assert.equal(runNfa(pinned.compiler.nodes, pinned.start, "ba"), false);
  });

  test("refuses a lowering past the 512-state cap", () => {
    const within = lower("(a{60}){8}");
    assert.ok(within.start !== undefined);
    assert.ok(within.compiler.nodes.length <= 512);
    const over = lower("(a{60}){10}");
    assert.equal(over.start, undefined);
    assert.equal(over.compiler.nodes.length, 512);
  });
});
