import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { followScroller, holdAnchor, keepNote } from "./anchor";

/** The frames `requestAnimationFrame` queued, run one frame at a time. */
const frames: (() => void)[] = [];

const runFrames = (count: number) => {
  Array.from({ length: count }).forEach(() => {
    frames.splice(0).forEach((callback) => {
      callback();
    });
  });
};

type Row = {
  readonly getBoundingClientRect: () => { bottom: number; top: number };
  readonly height: number;
  readonly isConnected: true;
};

/**
 * A scroller 300 px tall over rows of `height` px stacked from its top, its
 * own top at 0. `drops` makes it ignore writes, as iOS does under a finger.
 */
const pageOf = (count: number, height = 30) => {
  const rows: Row[] = [];
  const state = { drops: false, scrollTop: 0 };
  const listeners = new Map<string, ((event: object) => void)[]>();
  const topOf = (row: Row) =>
    rows
      .slice(0, rows.indexOf(row))
      .reduce((sum, { height: each }) => sum + each, 0) - state.scrollTop;
  const rowOf = (size: number): Row => {
    const row: Row = {
      getBoundingClientRect: () => ({
        bottom: topOf(row) + size,
        top: topOf(row),
      }),
      height: size,
      isConnected: true,
    };
    return row;
  };
  rows.push(...Array.from({ length: count }, () => rowOf(height)));
  const scroller = Object.defineProperties(Object.create(null), {
    addEventListener: {
      value: (type: string, listener: (event: object) => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), listener]);
      },
    },
    clientHeight: { value: 300 },
    getBoundingClientRect: { value: () => ({ top: 0 }) },
    querySelectorAll: { value: () => rows },
    removeEventListener: {
      value: (type: string, listener: (event: object) => void) => {
        listeners.set(
          type,
          (listeners.get(type) ?? []).filter((known) => known !== listener),
        );
      },
    },
    scrollHeight: {
      get: () => rows.reduce((sum, { height: each }) => sum + each, 0),
    },
    scrollTop: {
      get: () => state.scrollTop,
      set: (value: number) => {
        if (!state.drops) state.scrollTop = value;
      },
    },
  }) as HTMLElement;
  const fire = (type: string, touches = 0, target?: object) => {
    (listeners.get(type) ?? []).forEach((listener) => {
      listener(
        type === "scroll" ? {} : { target, touches: { length: touches } },
      );
    });
  };
  return {
    /** Rows of `size` px arrive at the top. */
    arrive: (arriving: number, size = height) => {
      rows.unshift(...Array.from({ length: arriving }, () => rowOf(size)));
    },
    fire,
    listeners,
    /** The row at `index` measures `size` px. */
    resize: (index: number, size: number) => {
      rows.splice(index, 1, rowOf(size));
    },
    scroller,
    /** The person scrolls to `top`. */
    scrollTo: (top: number) => {
      state.scrollTop = top;
      fire("scroll");
    },
    state,
  };
};

beforeEach(() => {
  frames.length = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
    frames.push(callback);
    return frames.length;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** An element a touch starts on, which hears the touch end. */
const touchedOf = () => {
  const ends = new Map<string, (event: object) => void>();
  const target = {
    addEventListener: (type: string, listener: (event: object) => void) => {
      ends.set(type, listener);
    },
  };
  /** The touch ends on the element alone, as on a row that unmounted. */
  const end = () => {
    ends.get("touchend")?.({ target, touches: { length: 0 } });
  };
  return { end, target };
};

/** A list that holds none of the page's rows. */
const otherList = Object.assign(Object.create(null) as Element, {
  contains: () => false,
});

/** A page scrolled to 300 px, its scroller followed: the row at index 10 is the first in view. */
const followedPage = () => {
  const page = pageOf(40);
  const stop = followScroller(page.scroller);
  page.scrollTo(300);
  return { ...page, stop };
};

describe("holdAnchor", () => {
  it("moves the scroller by as far as rows that arrived above pushed the row in view", () => {
    const { arrive, scroller, stop } = followedPage();
    arrive(3);
    holdAnchor(scroller);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("leaves a scroll since the note as the person left it", () => {
    const { arrive, scroller, state, stop } = followedPage();
    // The person scrolled and the scroll event has not come yet.
    state.scrollTop = 250;
    arrive(3);
    holdAnchor(scroller);
    expect(scroller.scrollTop).toBe(250);
    stop();
  });

  it("waits while a finger is down, then moves once the scroll settles", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    fire("touchstart", 1);
    arrive(3);
    holdAnchor(scroller);
    runFrames(40);
    expect(scroller.scrollTop).toBe(300);
    fire("touchend");
    runFrames(10);
    expect(scroller.scrollTop).toBe(300);
    runFrames(15);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("waits for a finger that lands again while the scroll settles", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    fire("touchstart", 1);
    arrive(3);
    holdAnchor(scroller);
    fire("touchend");
    runFrames(5);
    fire("touchstart", 1);
    runFrames(40);
    expect(scroller.scrollTop).toBe(300);
    fire("touchend");
    runFrames(25);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("hears a touch end on a row that unmounted under the finger", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    const { end, target } = touchedOf();
    fire("touchstart", 1, target);
    arrive(3);
    holdAnchor(scroller);
    end();
    runFrames(25);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("stops waiting for a scroll that never goes quiet", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    fire("touchstart", 1);
    arrive(3);
    holdAnchor(scroller);
    fire("touchend");
    Array.from({ length: 400 }).forEach(() => {
      fire("scroll");
      runFrames(1);
    });
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("leaves a row of another list to that list", () => {
    const { arrive, scroller, stop } = followedPage();
    arrive(3);
    holdAnchor(scroller, otherList);
    expect(scroller.scrollTop).toBe(300);
    stop();
  });

  it("keeps the note for the list that holds the row when another list goes first", () => {
    const { arrive, scroller, stop } = followedPage();
    const ownList = Object.assign(Object.create(null) as Element, {
      contains: () => true,
    });
    arrive(3);
    holdAnchor(scroller, otherList);
    holdAnchor(scroller, ownList);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("ends the gesture on touchcancel as on touchend", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    fire("touchstart", 1);
    arrive(3);
    holdAnchor(scroller);
    fire("touchcancel");
    runFrames(25);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("keeps waiting while a second finger stays down", () => {
    const { arrive, fire, scroller, stop } = followedPage();
    fire("touchstart", 2);
    arrive(3);
    holdAnchor(scroller);
    fire("touchend", 1);
    runFrames(40);
    expect(scroller.scrollTop).toBe(300);
    fire("touchend");
    runFrames(25);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("writes nothing while the scroller bounces past an edge", () => {
    const { arrive, scroller, scrollTo, stop } = followedPage();
    scrollTo(1000);
    arrive(3);
    holdAnchor(scroller);
    runFrames(40);
    expect(scroller.scrollTop).toBe(1000);
    scrollTo(800);
    runFrames(25);
    expect(scroller.scrollTop).toBe(890);
    stop();
  });

  it("takes a fractional px past the end for no bounce", () => {
    const { arrive, scroller, scrollTo, stop } = followedPage();
    // Three rows arrive under an offset 0.5 px past the new end, 990.
    scrollTo(990.5);
    arrive(3);
    holdAnchor(scroller);
    expect(scroller.scrollTop).toBe(1080.5);
    stop();
  });

  it("tries a write the browser dropped again once the scroll settles", () => {
    const { arrive, scroller, state, stop } = followedPage();
    state.drops = true;
    arrive(3);
    holdAnchor(scroller);
    expect(scroller.scrollTop).toBe(300);
    state.drops = false;
    runFrames(25);
    expect(scroller.scrollTop).toBe(390);
    stop();
  });

  it("stops waiting for a bounce that never ends", () => {
    const { arrive, scroller, scrollTo, stop } = followedPage();
    scrollTo(1000);
    arrive(3);
    holdAnchor(scroller);
    runFrames(400);
    expect(frames).toHaveLength(0);
    expect(scroller.scrollTop).toBe(1090);
    stop();
  });

  it("gives up on a write the browser keeps dropping", () => {
    const { arrive, scroller, state, stop } = followedPage();
    state.drops = true;
    arrive(3);
    holdAnchor(scroller);
    runFrames(200);
    expect(frames).toHaveLength(0);
    stop();
  });

  it("takes a scroll the virtualizer wrote to correct a size for none of the person's (keepNote)", () => {
    const { arrive, resize, scroller, state, stop } = followedPage();
    // A row above measures 28 px, not 30, and the virtualizer scrolls 2 px
    // up to keep the rows in view still.
    resize(0, 28);
    state.scrollTop = 298;
    keepNote(scroller);
    arrive(3);
    holdAnchor(scroller);
    expect(scroller.scrollTop).toBe(388);
    stop();
  });
});

describe("followScroller", () => {
  it("listens once for every list in the scroller, and stops with the last one", () => {
    const { listeners, scroller } = pageOf(10);
    const stops = [followScroller(scroller), followScroller(scroller)];
    expect(listeners.get("scroll")).toHaveLength(1);
    stops[0]?.();
    expect(listeners.get("scroll")).toHaveLength(1);
    stops[1]?.();
    expect(listeners.get("scroll")).toHaveLength(0);
  });
});
