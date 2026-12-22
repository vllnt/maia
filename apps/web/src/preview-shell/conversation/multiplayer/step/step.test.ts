import { describe, expect, it } from "vitest";

import { type MentionPress, mentionStepOf } from "./step";

const press = (
  key: string,
  extra: Partial<MentionPress> = {},
): MentionPress => ({
  isComposing: false,
  key,
  shiftKey: false,
  ...extra,
});

describe("mentionStepOf", () => {
  it("moves the highlight with the arrows and wraps at both ends", () => {
    expect(mentionStepOf(press("ArrowDown"), 3, 0)).toEqual({
      kind: "move",
      row: 1,
    });
    expect(mentionStepOf(press("ArrowDown"), 3, 2)).toEqual({
      kind: "move",
      row: 0,
    });
    expect(mentionStepOf(press("ArrowUp"), 3, 0)).toEqual({
      kind: "move",
      row: 2,
    });
  });

  it("picks the highlighted row on Enter or Tab", () => {
    expect(mentionStepOf(press("Enter"), 2, 0)).toEqual({ kind: "pick" });
    expect(mentionStepOf(press("Tab"), 2, 1)).toEqual({ kind: "pick" });
  });

  it("closes the menu on Escape, even with no row", () => {
    expect(mentionStepOf(press("Escape"), 2, 0)).toEqual({ kind: "dismiss" });
    expect(mentionStepOf(press("Escape"), 0, 0)).toEqual({ kind: "dismiss" });
  });

  it("leaves Shift+Enter and IME composition to the field", () => {
    expect(mentionStepOf(press("Enter", { shiftKey: true }), 2, 0)).toBe(
      undefined,
    );
    expect(mentionStepOf(press("Enter", { isComposing: true }), 2, 0)).toBe(
      undefined,
    );
    expect(mentionStepOf(press("Escape", { isComposing: true }), 2, 0)).toBe(
      undefined,
    );
  });

  it("leaves every key but Escape to the field while no row matches", () => {
    expect(mentionStepOf(press("Enter"), 0, 0)).toBe(undefined);
    expect(mentionStepOf(press("ArrowDown"), 0, 0)).toBe(undefined);
  });

  it("leaves other keys to the field", () => {
    expect(mentionStepOf(press("a"), 2, 0)).toBe(undefined);
  });
});
