import { describe, expect, it } from "vitest";

import { blocksOf, codeBlocksOf } from "./blocks";

describe("blocksOf", () => {
  it("keeps text without a fence as one prose block", () => {
    expect(blocksOf("Just words.")).toEqual([
      { at: 0, kind: "prose", text: "Just words." },
    ]);
  });

  it("splits prose and a fenced block with its language", () => {
    const text = "Run this:\n```sh\npnpm test\n```\nThen look.";
    expect(blocksOf(text)).toEqual([
      { at: 0, kind: "prose", text: "Run this:" },
      { at: 10, code: "pnpm test", kind: "code", language: "sh" },
      { at: 29, kind: "prose", text: "Then look." },
    ]);
  });

  it("reads a fence without a language and keeps blank lines in the code", () => {
    expect(blocksOf("```\na\n\nb\n```")).toEqual([
      { at: 0, code: "a\n\nb", kind: "code" },
    ]);
  });

  it("leaves an unclosed fence as prose", () => {
    expect(blocksOf("Start\n```ts\nconst a = 1")).toEqual([
      { at: 0, kind: "prose", text: "Start\n```ts\nconst a = 1" },
    ]);
  });

  it("does not take inline backticks for a fence", () => {
    expect(blocksOf("Use ```x``` inline")).toEqual([
      { at: 0, kind: "prose", text: "Use ```x``` inline" },
    ]);
  });
});

describe("codeBlocksOf", () => {
  it("gives every block's code in order", () => {
    expect(codeBlocksOf("```\none\n```\nmid\n```js\ntwo\n```")).toEqual([
      "one",
      "two",
    ]);
  });
});
