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

void describe("codeBlocksOf", () => {
  void it("gives every block's code in order", () => {
    assert.deepEqual(codeBlocksOf("```\none\n```\nmid\n```js\ntwo\n```"), [
      "one",
      "two",
    ]);
  });
});
