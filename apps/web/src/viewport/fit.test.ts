import { describe, expect, it } from "vitest";

import { fitHeightOf, type FitWindow, followFit } from "./fit";

const ignore = () => {
  // The frame needs no telling here.
};

/** A visual viewport the test resizes, scrolls and zooms. */
class FakeVisual extends EventTarget {
  height: number;
  scale = 1;

  constructor(height: number) {
    super();
    this.height = height;
  }
}

/** An iPhone-sized window: 778 px of layout, its document at `scrollY`. */
const fakeWindow = (visual: FakeVisual) => {
  const view = {
    document: { documentElement: { clientHeight: 778 } },
    scrolls: [] as (readonly [number, number])[],
    scrollTo: (x: number, y: number) => {
      view.scrolls.push([x, y]);
      view.scrollX = x;
      view.scrollY = y;
    },
    scrollX: 0,
    scrollY: 0,
    visualViewport: visual,
  };
  return view satisfies FitWindow;
};

describe("fitHeightOf", () => {
  it("holds the visible height while a keyboard covers an unzoomed window", () => {
    expect(fitHeightOf({ height: 409.5, layoutHeight: 778, scale: 1 })).toBe(
      409,
    );
  });

  it("keeps the CSS height when the whole window shows, as on a desktop", () => {
    expect(
      fitHeightOf({ height: 778, layoutHeight: 778, scale: 1 }),
    ).toBeUndefined();
    expect(
      fitHeightOf({ height: 777.5, layoutHeight: 778, scale: 1 }),
    ).toBeUndefined();
    expect(
      fitHeightOf({ height: 900, layoutHeight: 778, scale: 1 }),
    ).toBeUndefined();
  });

  it("keeps the CSS height under a pinch zoom, which shrinks the visible area too", () => {
    expect(
      fitHeightOf({ height: 389, layoutHeight: 778, scale: 2 }),
    ).toBeUndefined();
  });
});

describe("followFit", () => {
  it("scrolls the document back to the top when a keyboard opens, and tells the frame", () => {
    const visual = new FakeVisual(778);
    const view = fakeWindow(visual);
    const heights: (number | undefined)[] = [];
    const stop = followFit(view, (height) => heights.push(height));
    // The keyboard opens: the browser shrinks the visual viewport and scrolls the page up.
    visual.height = 409;
    view.scrollY = 369;
    visual.dispatchEvent(new Event("resize"));
    expect(view.scrolls).toEqual([[0, 0]]);
    visual.dispatchEvent(new Event("scroll"));
    expect(view.scrolls).toEqual([[0, 0]]);
    // The keyboard closes.
    visual.height = 778;
    visual.dispatchEvent(new Event("resize"));
    expect(heights).toEqual([409, 409, undefined]);
    stop();
    visual.dispatchEvent(new Event("resize"));
    expect(heights).toHaveLength(3);
  });

  it("leaves the scroll alone with no keyboard open, or under a pinch zoom", () => {
    const visual = new FakeVisual(778);
    const view = fakeWindow(visual);
    const stop = followFit(view, ignore);
    view.scrollY = 120;
    visual.dispatchEvent(new Event("scroll"));
    visual.height = 389;
    visual.scale = 2;
    visual.dispatchEvent(new Event("resize"));
    expect(view.scrolls).toEqual([]);
    stop();
  });
});
