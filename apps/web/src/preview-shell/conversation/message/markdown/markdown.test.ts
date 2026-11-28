import { describe, expect, it } from "vitest";

import { inlineOf, markdownOf } from "./markdown";

describe("markdownOf", () => {
  it("reads headings, lists, quotes, rules and paragraphs in order", () => {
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
    expect(blocks).toEqual([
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

  it("keeps raw HTML as text, so a reply never injects markup", () => {
    expect(markdownOf("<script>alert(1)</script>")).toEqual([
      { kind: "paragraph", text: "<script>alert(1)</script>" },
    ]);
  });
});

describe("inlineOf", () => {
  it("splits inline code first, so its content stays literal, then bold", () => {
    expect(inlineOf("Run `pnpm **test**` then **check** it")).toEqual([
      { kind: "text", text: "Run " },
      { kind: "code", text: "pnpm **test**" },
      { kind: "text", text: " then " },
      { kind: "bold", text: "check" },
      { kind: "text", text: " it" },
    ]);
  });

  it("leaves a lone backtick as text", () => {
    expect(inlineOf("a ` b")).toEqual([{ kind: "text", text: "a ` b" }]);
  });
});
