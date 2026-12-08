import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { inlineOf, markdownOf } from "./markdown.js";

void describe("markdownOf", () => {
  void it("reads headings, lists, quotes, rules and paragraphs in order", () => {
    const blocks = markdownOf(
      [
        "## Plan",
        "",
        "- read the logs",
        "- [x] fix the retry",
        "",
        "3. ship",
        "4. watch",
        "",
        "> the Node said so",
        "> twice",
        "",
        "---",
        "Done.",
        "Really.",
      ].join("\n"),
    );
    assert.deepEqual(blocks, [
      { kind: "heading", level: 2, text: "Plan" },
      {
        items: [
          { text: "read the logs" },
          { checked: true, text: "fix the retry" },
        ],
        kind: "list",
        ordered: false,
        start: 1,
      },
      {
        items: [{ text: "ship" }, { text: "watch" }],
        kind: "list",
        ordered: true,
        start: 3,
      },
      { kind: "quote", text: "the Node said so\ntwice" },
      { kind: "rule" },
      { kind: "paragraph", text: "Done.\nReally." },
    ]);
  });

  void it("keeps raw HTML as text, so a reply never injects markup", () => {
    assert.deepEqual(markdownOf("<script>alert(1)</script>"), [
      { kind: "paragraph", text: "<script>alert(1)</script>" },
    ]);
  });
});

void describe("inlineOf", () => {
  void it("splits inline code first, so its content stays literal, then bold", () => {
    assert.deepEqual(inlineOf("Run `pnpm **test**` then **check** it"), [
      { kind: "text", text: "Run " },
      { kind: "code", text: "pnpm **test**" },
      { kind: "text", text: " then " },
      { kind: "bold", text: "check" },
      { kind: "text", text: " it" },
    ]);
  });

  void it("leaves a lone backtick as text", () => {
    assert.deepEqual(inlineOf("a ` b"), [{ kind: "text", text: "a ` b" }]);
  });
});
