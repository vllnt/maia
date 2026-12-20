import assert from "node:assert/strict";

import { describe, test } from "vitest";

import { compileTerminalWaitRegex } from "./wait-pattern.js";

describe("terminal contract", () => {
  test("executes adversarial regex patterns in linear time with zero backtracking", () => {
    const evilInput = `${"a".repeat(2000)}!`;
    (["(a+)+$", "(a|a)+$", "(a|ab)+$"] as const).forEach((pattern) => {
      const match = compileTerminalWaitRegex(pattern);
      assert.ok(match !== undefined, pattern);
      const started = performance.now();
      assert.equal(match(evilInput), false);
      const elapsedMs = performance.now() - started;
      assert.ok(elapsedMs < 50, `${pattern} took ${String(elapsedMs)}ms`);
      assert.equal(match("aaaa"), true);
    });
    const anchored = compileTerminalWaitRegex("^ready:\\s+[0-9]{2,4}$");
    assert.ok(anchored !== undefined);
    assert.equal(anchored("ready: 8080"), true);
    assert.equal(anchored("x ready: 8080"), false);

    // Nested nullable repetitions simplify to empty in O(1) without stalling.
    const startedEmpty = performance.now();
    const emptyNested = compileTerminalWaitRegex("(((()?){64}){64}){64}");
    assert.ok(emptyNested !== undefined);
    assert.ok(performance.now() - startedEmpty < 25);
    assert.equal(emptyNested(""), true);

    // Non-empty combinatorial repetitions hit the compile step/state budget fast.
    const startedBoom = performance.now();
    assert.equal(compileTerminalWaitRegex("((a?){64}){64}"), undefined);
    assert.ok(performance.now() - startedBoom < 25);

    // Any over-budget alternation branch rejects the entire pattern.
    assert.equal(compileTerminalWaitRegex("ok|(a{60}){10}"), undefined);
    assert.equal(compileTerminalWaitRegex("(a{60}){10}|ok"), undefined);

    // Shorthand class escapes cannot form character-class ranges.
    assert.equal(compileTerminalWaitRegex("[\\d-z]"), undefined);
    assert.equal(compileTerminalWaitRegex("[a-\\d]"), undefined);
    assert.equal(compileTerminalWaitRegex("[\\w-\\s]"), undefined);
    const trailingHyphen = compileTerminalWaitRegex("^[\\d-]+$");
    assert.ok(trailingHyphen !== undefined);
    assert.equal(trailingHyphen("42-7"), true);
    assert.equal(trailingHyphen("a"), false);
  });
});
