import { describe, expect, it } from "vitest";

import { MISSING } from "./gaps";
import { LEVELS, type Missing } from "./model";

describe("the levels", () => {
  it("lists user, Workspace, Project and Agent once each, the broadest first", () => {
    expect(LEVELS.map(({ id }) => id)).toEqual([
      "user",
      "workspace",
      "project",
      "agent",
    ]);
  });
});

describe("what the Node lacks", () => {
  const gaps: readonly Missing[] = Object.values(MISSING);

  it("gives each gap words to show", () => {
    gaps.forEach(({ text }) => {
      expect(text.trim()).not.toBe("");
    });
  });

  it("shows no operation id in those words", () => {
    gaps.forEach(({ ops = [], proposed = [], text }) => {
      [...ops, ...proposed].forEach((operation) => {
        expect(text).not.toContain(operation);
      });
    });
  });
});
