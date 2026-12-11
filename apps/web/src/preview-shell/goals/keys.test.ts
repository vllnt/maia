import { describe, expect, it } from "vitest";

import { goalKeyOf, movedFocusOf, priorityOfDigit } from "./keys";

const press = (
  key: string,
  extra: Partial<Parameters<typeof goalKeyOf>[0]> = {},
) =>
  goalKeyOf({
    altKey: false,
    ctrlKey: false,
    key,
    metaKey: false,
    typing: false,
    ...extra,
  });

describe("goalKeyOf", () => {
  it("maps every Tasks key in either case, and leaves the frame's N alone", () => {
    expect(
      [
        "j",
        "K",
        "Enter",
        "c",
        "V",
        "e",
        "p",
        "y",
        "X",
        "a",
        "s",
        "f",
        "/",
        "n",
      ].map((key) => press(key)),
    ).toEqual([
      "next",
      "previous",
      "open",
      "new",
      "view",
      "edit",
      "priority",
      "accept",
      "decline",
      "assign",
      "state",
      "filters",
      "search",
      undefined,
    ]);
  });

  it("ignores keys while the person types or holds a modifier", () => {
    expect(press("j", { typing: true })).toBeUndefined();
    expect(press("c", { metaKey: true })).toBeUndefined();
    expect(press("k", { ctrlKey: true })).toBeUndefined();
  });
});

describe("priorityOfDigit", () => {
  it("reads 1 to 4 as urgent, high, normal and low, and nothing else", () => {
    expect(["1", "2", "3", "4"].map(priorityOfDigit)).toEqual([
      "urgent",
      "high",
      "normal",
      "low",
    ]);
    expect(["0", "5", "q"].map(priorityOfDigit)).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("movedFocusOf", () => {
  const ids = ["a", "b", "c"];

  it("starts on the first goal and clamps at both ends", () => {
    expect(movedFocusOf(ids, undefined, "next")).toBe("a");
    expect(movedFocusOf(ids, "a", "next")).toBe("b");
    expect(movedFocusOf(ids, "c", "next")).toBe("c");
    expect(movedFocusOf(ids, "a", "previous")).toBe("a");
    expect(movedFocusOf([], "a", "next")).toBeUndefined();
  });
});
