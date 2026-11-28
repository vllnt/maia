import { describe, expect, it } from "vitest";

import { CHANGE_MARK, splitEdgeOf, splitOf } from "./classes";

describe("the pane split", () => {
  it("sits side by side in the bottom panel from md and stacks in the right panel", () => {
    expect(splitOf("bottom")).toBe("flex-col md:flex-row");
    expect(splitOf("right")).toBe("flex-col");
    expect(splitEdgeOf("bottom")).toContain("md:border-r");
    expect(splitEdgeOf("right")).toBe("border-b");
  });
});

describe("the change marks", () => {
  it("gives each change git's one letter", () => {
    expect(
      Object.entries(CHANGE_MARK).map(([change, { letter }]) => [
        change,
        letter,
      ]),
    ).toEqual([
      ["added", "A"],
      ["deleted", "D"],
      ["modified", "M"],
      ["renamed", "R"],
    ]);
  });
});
