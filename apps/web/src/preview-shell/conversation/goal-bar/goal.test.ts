import { describe, expect, it } from "vitest";

import { editedText, type GoalColumn, stateLabelOf } from "./goal";

describe("editedText", () => {
  it("saves the typed text without the blank space around it", () => {
    expect(editedText("Ship v1", "  Ship v2 ")).toBe("Ship v2");
  });

  it.each([
    ["an empty edit", "Ship v1", "   "],
    ["an edit that changes nothing", "Ship v1", "Ship v1"],
    ["a change in blank space only", "Ship v1 ", " Ship v1"],
  ])("saves nothing for %s", (_name, current, typed) => {
    expect(editedText(current, typed)).toBeUndefined();
  });
});

describe("stateLabelOf", () => {
  it.each<[GoalColumn, string]>([
    ["backlog", "Backlog"],
    ["in-progress", "In progress"],
    ["done", "Done"],
    ["failed", "Failed"],
    ["cancelled", "Cancelled"],
  ])("words %s as %s, as the goal rows do", (column, label) => {
    expect(stateLabelOf(column)).toBe(label);
  });
});
