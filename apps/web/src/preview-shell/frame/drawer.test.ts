import { describe, expect, it } from "vitest";

import { SWIPE_CLOSE_PX, swipeCloses } from "./drawer";

describe("swipeCloses", () => {
  it("closes a left drawer on a swipe to the left", () => {
    expect(swipeCloses("left", -SWIPE_CLOSE_PX, 0)).toBe(true);
    expect(swipeCloses("left", -(SWIPE_CLOSE_PX - 1), 0)).toBe(false);
    expect(swipeCloses("left", SWIPE_CLOSE_PX * 2, 0)).toBe(false);
  });

  it("closes a right drawer on a swipe to the right", () => {
    expect(swipeCloses("right", SWIPE_CLOSE_PX, 10)).toBe(true);
    expect(swipeCloses("right", -SWIPE_CLOSE_PX * 2, 0)).toBe(false);
  });

  it("keeps a drawer open while the person scrolls", () => {
    expect(swipeCloses("right", SWIPE_CLOSE_PX, SWIPE_CLOSE_PX * 2)).toBe(
      false,
    );
  });
});
