import { describe, expect, it } from "vitest";

import { goalKeyOf, movedFocusOf } from "./keys";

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
  it("maps J, K, Enter, N and S in either case", () => {
    expect(["j", "K", "Enter", "n", "S", "x"].map((key) => press(key))).toEqual(
      ["next", "previous", "open", "new", "start", undefined],
    );
  });

  it("ignores keys while the person types or holds a modifier", () => {
    expect(press("j", { typing: true })).toBeUndefined();
    expect(press("n", { metaKey: true })).toBeUndefined();
    expect(press("k", { ctrlKey: true })).toBeUndefined();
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
