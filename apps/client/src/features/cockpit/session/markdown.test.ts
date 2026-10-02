import assert from "node:assert/strict";
import test from "node:test";

import { inlineSpans, markdownBlocks } from "./markdown.ts";

void test("splits headings, items, fenced code and paragraphs", () => {
  const blocks = markdownBlocks(
    [
      "# Plan",
      "First line",
      "second line with `code` and **bold**.",
      "",
      "- one",
      "2. two",
      "```ts",
      "const a = 1;",
      "",
      "```",
      "tail",
    ].join("\n"),
  );
  assert.deepEqual(
    blocks.map((block) => block.kind),
    ["heading", "paragraph", "item", "item", "code", "paragraph"],
  );
  assert.deepEqual(blocks[4], { kind: "code", text: "const a = 1;\n" });
  assert.deepEqual(inlineSpans("a `b` **c** d"), [
    { text: "a " },
    { code: true, text: "b" },
    { text: " " },
    { strong: true, text: "c" },
    { text: " d" },
  ]);
});

void test("markup stays literal text and an open fence runs to the end", () => {
  const html = '<img src=x onerror="alert(1)"> [link](javascript:alert(1))';
  assert.deepEqual(markdownBlocks(html), [
    { kind: "paragraph", spans: [{ text: html }] },
  ]);
  assert.deepEqual(markdownBlocks("```\nstreaming"), [
    { kind: "code", text: "streaming" },
  ]);
  const huge = "x".repeat(70_000);
  assert.deepEqual(markdownBlocks(huge), [
    { kind: "paragraph", spans: [{ text: huge }] },
  ]);
});
