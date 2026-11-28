import { describe, expect, it } from "vitest";

import { homeKeyOf, type HomePress, movedTo } from "./keys";

const press = (key: string, extra: Partial<HomePress> = {}): HomePress => ({
  altKey: false,
  ctrlKey: false,
  inTextField: false,
  key,
  metaKey: false,
  shiftKey: false,
  ...extra,
});

describe("homeKeyOf", () => {
  it.each([
    ["j", "next"],
    ["J", "next"],
    ["ArrowDown", "next"],
    ["k", "previous"],
    ["ArrowUp", "previous"],
    ["Enter", "open"],
    ["x", "select"],
    ["n", "new"],
    ["Escape", "clear"],
    ["Home", "first"],
    ["End", "last"],
  ])("maps %s to %s", (key, action) => {
    expect(homeKeyOf(press(key))).toBe(action);
  });

  it("starts a new Session on Mod+Enter, Cmd or Ctrl", () => {
    expect(homeKeyOf(press("Enter", { metaKey: true }))).toBe("new");
    expect(homeKeyOf(press("Enter", { ctrlKey: true }))).toBe("new");
  });

  it("leaves Shift+N to the frame, other Mod chords to the browser, and a text field its keys", () => {
    expect(homeKeyOf(press("N", { shiftKey: true }))).toBeUndefined();
    expect(homeKeyOf(press("k", { metaKey: true }))).toBeUndefined();
    expect(homeKeyOf(press("j", { altKey: true }))).toBeUndefined();
    expect(homeKeyOf(press("j", { inTextField: true }))).toBeUndefined();
    expect(
      homeKeyOf(press("Enter", { inTextField: true, metaKey: true })),
    ).toBeUndefined();
    expect(homeKeyOf(press("q"))).toBeUndefined();
  });
});

describe("movedTo", () => {
  it("starts at the first row and stops at either end", () => {
    expect(movedTo("next", 3, -1)).toBe(0);
    expect(movedTo("next", 3, 2)).toBe(2);
    expect(movedTo("previous", 3, 0)).toBe(0);
    expect(movedTo("last", 3, 0)).toBe(2);
    expect(movedTo("first", 3, 2)).toBe(0);
    expect(movedTo("next", 0, -1)).toBe(-1);
  });
});
