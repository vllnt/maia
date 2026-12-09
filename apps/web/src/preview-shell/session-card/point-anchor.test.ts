import { describe, expect, it } from "vitest";

import { contextPointOf } from "./point-anchor";

describe("contextPointOf", () => {
  it("opens a right-click's menu at the pointer", () => {
    expect(contextPointOf({ button: 2, clientX: 640, clientY: 212 })).toEqual({
      x: 640,
      y: 212,
    });
  });

  it("keeps a second right-click's own place, not the first one's", () => {
    const first = contextPointOf({ button: 2, clientX: 40, clientY: 300 });
    const second = contextPointOf({ button: 2, clientX: 1200, clientY: 300 });
    expect(first).toEqual({ x: 40, y: 300 });
    expect(second).toEqual({ x: 1200, y: 300 });
  });

  it("opens at the pointer on a Mac's Control-click, which reports the main button", () => {
    expect(contextPointOf({ button: 0, clientX: 90, clientY: 18 })).toEqual({
      x: 90,
      y: 18,
    });
  });

  it("gives the menu key and Shift+F10 no place, so the menu sits at its row", () => {
    // Chromium reports a keyboard context menu's button as -1, with a place inside the element.
    expect(
      contextPointOf({ button: -1, clientX: 126, clientY: 118 }),
    ).toBeUndefined();
    // An engine that gives a keyboard context menu no place reports the corner.
    expect(
      contextPointOf({ button: 0, clientX: 0, clientY: 0 }),
    ).toBeUndefined();
  });
});
