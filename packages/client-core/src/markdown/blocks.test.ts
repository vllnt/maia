import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { blocksOf, codeBlocksOf } from "./blocks.js";

void describe("blocksOf", () => {
  void it("keeps text without a fence as one prose block", () => {
    assert.deepEqual(blocksOf("Just words."), [
      { at: 0, kind: "prose", text: "Just words." },
    ]);
  });

  void it("splits prose and a fenced block with its language", () => {
    const text = "Run this:\n```sh\npnpm test\n```\nThen look.";
    assert.deepEqual(blocksOf(text), [
      { at: 0, kind: "prose", text: "Run this:" },
      { at: 10, code: "pnpm test", kind: "code", language: "sh" },
      { at: 29, kind: "prose", text: "Then look." },
    ]);
  });

  void it("reads a fence without a language and keeps blank lines in the code", () => {
    assert.deepEqual(blocksOf("```\na\n\nb\n```"), [
      { at: 0, code: "a\n\nb", kind: "code" },
    ]);
  });

  void it("leaves an unclosed fence as prose", () => {
    assert.deepEqual(blocksOf("Start\n```ts\nconst a = 1"), [
      { at: 0, kind: "prose", text: "Start\n```ts\nconst a = 1" },
    ]);
  });

  void it("does not take inline backticks for a fence", () => {
    assert.deepEqual(blocksOf("Use ```x``` inline"), [
      { at: 0, kind: "prose", text: "Use ```x``` inline" },
    ]);
  });
});

/** Milliseconds a long crafted message may take: linear parsing needs about one. */
const BUDGET_MS = 100;

const elapsedMs = (run: () => unknown): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

void describe("blocksOf on long input", () => {
  void it("closes a longer fence only with at least as many backticks", () => {
    const nested = "````md\n```ts\nx\n```\n````";
    assert.deepEqual(blocksOf(nested), [
      { at: 0, code: "```ts\nx\n```", kind: "code", language: "md" },
    ]);
    assert.deepEqual(blocksOf("````md\nx\n```"), [
      { at: 0, kind: "prose", text: "````md\nx\n```" },
    ]);
  });

  void it("closes a fence written with CRLF line ends", () => {
    assert.deepEqual(blocksOf("```ts\r\nconst a = 1\r\n```\r\nok"), [
      { at: 0, code: "const a = 1\r", kind: "code", language: "ts" },
      { at: 23, kind: "prose", text: "\r\nok" },
    ]);
  });

  void it("reads an opening line of blanks without a line break within its budget", () => {
    const text = `\`\`\`${" ".repeat(50_000)}`;
    assert.ok(elapsedMs(() => blocksOf(text)) < BUDGET_MS);
    assert.deepEqual(blocksOf(text), [{ at: 0, kind: "prose", text }]);
  });

  void it("reads a long run of backticks within its budget", () => {
    assert.ok(elapsedMs(() => blocksOf("`".repeat(50_000))) < BUDGET_MS);
  });

  void it("reads many unclosed fences within its budget", () => {
    const text = "```a\n".repeat(10_000);
    assert.ok(elapsedMs(() => blocksOf(text)) < BUDGET_MS);
    assert.deepEqual(codeBlocksOf(text), []);
  });
});

void describe("codeBlocksOf", () => {
  void it("gives every block's code in order", () => {
    assert.deepEqual(codeBlocksOf("```\none\n```\nmid\n```js\ntwo\n```"), [
      "one",
      "two",
    ]);
  });
});
