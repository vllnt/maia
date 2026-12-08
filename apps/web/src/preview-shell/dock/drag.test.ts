import { describe, expect, it } from "vitest";

import {
  dropIndexOf,
  isDrag,
  isFocusTerminalKey,
  MORE_BUTTON_PX,
  overflowOf,
  stripFitOf,
  TAB_GAP_PX,
  tabIconWidthOf,
  tabKeyOf,
  tabWidthOf,
} from "./drag";

const PLAIN = { altKey: false, shiftKey: false };
const MOVE = { altKey: true, shiftKey: true };

describe("isDrag", () => {
  it("starts a drag once the pointer travels 4 px", () => {
    expect(isDrag(2, 2)).toBe(false);
    expect(isDrag(4, 0)).toBe(true);
    expect(isDrag(-3, -3)).toBe(true);
  });
});

describe("dropIndexOf", () => {
  const centres = [40, 120, 200];
  it.each([
    [0, 0],
    [39, 0],
    [41, 1],
    [150, 2],
    [500, 3],
  ])("puts a pointer at x %i before tab %i", (x, index) => {
    expect(dropIndexOf(centres, x)).toBe(index);
  });

  it("drops into an empty strip at 0", () => {
    expect(dropIndexOf([], 80)).toBe(0);
  });
});

describe("tabKeyOf", () => {
  it.each([
    ["ArrowRight", 1, 2],
    ["ArrowRight", 3, 0],
    ["ArrowLeft", 0, 3],
    ["ArrowLeft", 2, 1],
    ["Home", 2, 0],
    ["End", 1, 3],
  ])("%s on tab %i focuses tab %i", (key, index, target) => {
    expect(tabKeyOf(key, PLAIN, { count: 4, index: index })).toEqual({
      index: target,
      kind: "focus",
    });
  });

  it("moves the tab one place with Alt+Shift and an arrow, as an insert index", () => {
    expect(tabKeyOf("ArrowRight", MOVE, { count: 4, index: 1 })).toEqual({
      index: 3,
      kind: "reorder",
    });
    expect(tabKeyOf("ArrowLeft", MOVE, { count: 4, index: 2 })).toEqual({
      index: 1,
      kind: "reorder",
    });
  });

  it("does nothing past either end", () => {
    expect(tabKeyOf("ArrowLeft", MOVE, { count: 4, index: 0 })).toEqual({
      kind: "none",
    });
    expect(tabKeyOf("ArrowRight", MOVE, { count: 4, index: 3 })).toEqual({
      kind: "none",
    });
  });

  it("closes with Delete and lets other keys through", () => {
    expect(tabKeyOf("Delete", PLAIN, { count: 4, index: 1 })).toEqual({
      kind: "close",
    });
    expect(tabKeyOf("a", PLAIN, { count: 4, index: 1 })).toEqual({
      kind: "none",
    });
    expect(
      tabKeyOf(
        "ArrowRight",
        { altKey: true, shiftKey: false },
        { count: 4, index: 1 },
      ),
    ).toEqual({
      kind: "none",
    });
  });
});

const press = (
  key: string,
  mods: Partial<Record<"altKey" | "ctrlKey" | "metaKey", boolean>>,
) => ({
  altKey: false,
  ctrlKey: false,
  key,
  metaKey: false,
  ...mods,
});

describe("isFocusTerminalKey", () => {
  it("takes Ctrl+` and Cmd+`", () => {
    expect(isFocusTerminalKey(press("`", { ctrlKey: true }))).toBe(true);
    expect(isFocusTerminalKey(press("`", { metaKey: true }))).toBe(true);
  });

  it("ignores a bare backtick, Alt chords and other keys", () => {
    expect(isFocusTerminalKey(press("`", {}))).toBe(false);
    expect(
      isFocusTerminalKey(press("`", { altKey: true, ctrlKey: true })),
    ).toBe(false);
    expect(isFocusTerminalKey(press("j", { ctrlKey: true }))).toBe(false);
  });
});

describe("tabWidthOf", () => {
  it("grows with the label and the close button", () => {
    expect(tabWidthOf("Logs", false)).toBe(72);
    expect(tabWidthOf("Logs", true)).toBe(94);
    expect(tabWidthOf("Pull request", false)).toBeGreaterThan(
      tabWidthOf("Logs", false),
    );
  });
});

const fit = (count: number) => count * (100 + TAB_GAP_PX);

describe("overflowOf", () => {
  const widths = [100, 100, 100, 100];

  it("shows every tab that fits", () => {
    expect(overflowOf(widths, fit(4), 0)).toEqual({
      hidden: [],
      shown: [0, 1, 2, 3],
    });
  });

  it("keeps the leading tabs and moves the rest to the more menu", () => {
    expect(overflowOf(widths, fit(2) + MORE_BUTTON_PX, 0)).toEqual({
      hidden: [2, 3],
      shown: [0, 1],
    });
  });

  it("always shows the active tab, in its place", () => {
    expect(overflowOf(widths, fit(2) + MORE_BUTTON_PX, 3)).toEqual({
      hidden: [1, 2],
      shown: [0, 3],
    });
  });

  it("shows the active tab alone when nothing else fits", () => {
    expect(overflowOf(widths, 40, 2)).toEqual({
      hidden: [0, 1, 3],
      shown: [2],
    });
  });
});

describe("stripFitOf", () => {
  const widths = {
    compact: [100, tabIconWidthOf(false), tabIconWidthOf(false)],
    full: [100, 100, 100],
  };

  it("keeps every label while every tab fits", () => {
    expect(stripFitOf(widths, fit(3), 0)).toEqual({
      compact: false,
      hidden: [],
      shown: [0, 1, 2],
    });
  });

  it("shows the inactive tabs as icons before it hides any", () => {
    expect(stripFitOf(widths, fit(2), 0)).toEqual({
      compact: true,
      hidden: [],
      shown: [0, 1, 2],
    });
  });

  it("moves to the more menu what does not fit as an icon", () => {
    expect(stripFitOf(widths, 100 + TAB_GAP_PX + MORE_BUTTON_PX, 0)).toEqual({
      compact: true,
      hidden: [1, 2],
      shown: [0],
    });
  });
});
