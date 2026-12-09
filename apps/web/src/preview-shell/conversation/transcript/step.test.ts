import { describe, expect, it } from "vitest";

import { foldable, stepLabelOf, type ToolStep } from "./step";

describe("stepLabelOf", () => {
  it.each([
    ["Bash", "Bash ls -la\nmore", "terminal", "Ran", "ls -la"],
    ["command", "pnpm test", "terminal", "Ran", "pnpm test"],
    ["Edit", "Edit src/a.ts", "file", "Edited", "src/a.ts"],
    ["file_change", "2 file(s)", "file", "Edited", "2 file(s)"],
    ["Read", "Read README.md", "file", "Read", "README.md"],
    ["Grep", "Grep TODO", "search", "Searched", "TODO"],
    ["web_search", "effect layers", "search", "Searched", "effect layers"],
    ["TodoWrite", "TodoWrite ", "tool", "Todo write", ""],
    ["mcp__vault__secret_request", "x", "tool", "Secret request", "vault"],
    ["tracker.search", "", "tool", "Search", "tracker"],
  ] as const)(
    "names %s by what it did",
    (...[name, output, kind, verb, target]) => {
      expect(stepLabelOf(name, output)).toEqual({ kind, target, verb });
    },
  );

  it("reads an empty output as no target", () => {
    expect(stepLabelOf("Bash", "\n  \n").target).toBe("");
  });
});

const step = (patch: Partial<ToolStep> = {}): ToolStep => ({
  id: "t",
  kind: "tool",
  name: "Bash",
  outcome: "succeeded",
  output: "ls",
  turnId: "turn_1",
  ...patch,
});

const none = () => false;

describe("foldable", () => {
  it("folds a step the Node saw succeed in a turn it names", () => {
    expect(foldable(step(), none)).toBe(true);
  });

  it("keeps a failed, unknown, turnless or previewing step on its own row", () => {
    expect(foldable(step({ outcome: "failed" }), none)).toBe(false);
    const { outcome: _unknown, ...unknown } = step();
    expect(foldable(unknown, none)).toBe(false);
    const { turnId: _turnless, ...turnless } = step();
    expect(foldable(turnless, none)).toBe(false);
    expect(foldable(step(), () => true)).toBe(false);
  });
});
