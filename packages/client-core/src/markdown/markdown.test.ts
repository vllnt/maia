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

/** Milliseconds a long crafted line may take: linear parsing needs about one. */
const BUDGET_MS = 100;

const elapsedMs = (run: () => unknown): number => {
  const start = performance.now();
  run();
  return performance.now() - start;
};

void describe("markdownOf on long lines", () => {
  void it("keeps a heading's text without its blanks and closing marks", () => {
    assert.deepEqual(markdownOf("##  Plan  ## \n# C# #\n#   \n### #"), [
      { kind: "heading", level: 2, text: "Plan" },
      { kind: "heading", level: 1, text: "C#" },
      { kind: "heading", level: 1, text: "" },
      { kind: "heading", level: 3, text: "" },
    ]);
  });

  void it("reads a heading with a long run of blanks within its budget", () => {
    const line = `# a${" ".repeat(2000)}b`;
    assert.ok(elapsedMs(() => markdownOf(line)) < BUDGET_MS);
    assert.deepEqual(markdownOf(line), [
      { kind: "heading", level: 1, text: line.slice(2) },
    ]);
  });

  void it("rejects a bullet line that cannot match within its budget", () => {
    const line = `- ${" ".repeat(50_000)}\r`;
    assert.ok(elapsedMs(() => markdownOf(line)) < BUDGET_MS);
  });

  void it("rejects an ordered line that cannot match within its budget", () => {
    const line = `1. ${" ".repeat(50_000)}\r`;
    assert.ok(elapsedMs(() => markdownOf(line)) < BUDGET_MS);
  });

  void it("reads a long table row and a long pipe-only line within its budget", () => {
    const row = `| a ${" ".repeat(50_000)}|`;
    assert.ok(elapsedMs(() => markdownOf(`${row}\n|---|\n${row}`)) < BUDGET_MS);
    assert.ok(elapsedMs(() => markdownOf("|".repeat(50_000))) < BUDGET_MS);
  });
});

void describe("markdownOf on tables", () => {
  void it("reads a table between paragraphs, its cells fitted to the header", () => {
    assert.deepEqual(
      markdownOf(
        [
          "Before.",
          "| Step | Owner |",
          "| :--- | ---: |",
          "| ship | `a \\| b` |",
          "| docs |",
          "After.",
        ].join("\n"),
      ),
      [
        { kind: "paragraph", text: "Before." },
        {
          kind: "table",
          rows: [
            ["Step", "Owner"],
            ["ship", "`a | b`"],
            ["docs", ""],
          ],
        },
        { kind: "paragraph", text: "After." },
      ],
    );
  });

  void it("keeps pipes without a matching delimiter row as a paragraph", () => {
    assert.deepEqual(markdownOf("a | b\n| --- |"), [
      { kind: "paragraph", text: "a | b\n| --- |" },
    ]);
  });

  void it("ends a table at 1,000 cells and keeps the rows past it as text", () => {
    const wide = Array.from({ length: 100 }, (_, at) => `c${String(at)}`);
    const rows = Array.from({ length: 2000 }, () => "| x |");
    const blocks = markdownOf(
      [`| ${wide.join(" | ")} |`, `|${" --- |".repeat(100)}`, ...rows].join(
        "\n",
      ),
    );
    const [table, rest] = blocks;
    assert.equal(table?.kind === "table" ? table.rows.length : -1, 10);
    assert.equal(
      rest?.kind === "paragraph" ? rest.text.length : -1,
      1991 * 6 - 1,
    );
    assert.equal(blocks.length, 2);
  });

  void it("reads thousands of tables in one pass, without deep recursion", () => {
    const text = Array.from(
      { length: 50_000 },
      () => "| a |\n| - |\n| b |\nx",
    ).join("\n");
    const blocks = markdownOf(text);
    assert.equal(blocks.length, 100_000);
    assert.deepEqual(blocks.slice(-2), [
      { kind: "table", rows: [["a"], ["b"]] },
      { kind: "paragraph", text: "x" },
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
