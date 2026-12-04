import { describe, expect, it } from "vitest";

import { HEIGHT } from "./protocol";
import {
  type FrameEvent,
  frameReducer,
  type FrameState,
  LOADING,
} from "./state";

const play = (events: readonly FrameEvent[], from: FrameState = LOADING) =>
  events.reduce(frameReducer, from);

describe("frameReducer", () => {
  it("is live once the frame answers, at the height it reports", () => {
    expect(play([{ kind: "ready" }])).toEqual({ kind: "live" });
    expect(play([{ kind: "ready" }, { height: 300, kind: "height" }])).toEqual({
      height: 300,
      kind: "live",
    });
  });

  it("caps a tall page and keeps a short one visible", () => {
    expect(
      play([{ kind: "ready" }, { height: 50_000, kind: "height" }]),
    ).toEqual({ height: HEIGHT.cap, kind: "live" });
    expect(play([{ kind: "ready" }, { height: 1, kind: "height" }])).toEqual({
      height: HEIGHT.least,
      kind: "live",
    });
  });

  it("keeps the same state for the same height, so a page that repeats itself redraws nothing", () => {
    const live = play([{ kind: "ready" }, { height: 300, kind: "height" }]);
    expect(frameReducer(live, { height: 299.5, kind: "height" })).toBe(live);
    expect(frameReducer(live, { kind: "ready" })).toBe(live);
  });

  it("takes no height from a frame that never said it was ready", () => {
    expect(play([{ height: 300, kind: "height" }])).toBe(LOADING);
  });

  it("is unavailable when the deadline passes in silence", () => {
    expect(play([{ kind: "expired" }])).toEqual({ kind: "unavailable" });
  });

  it("stays live when the deadline passes after the frame answered", () => {
    const live = play([{ kind: "ready" }]);
    expect(frameReducer(live, { kind: "expired" })).toBe(live);
  });

  it("comes back when a slow frame answers after the deadline", () => {
    expect(play([{ kind: "expired" }, { kind: "ready" }])).toEqual({
      kind: "live",
    });
  });

  it("has left once the frame says its page tried to leave", () => {
    expect(play([{ kind: "ready" }, { kind: "left" }])).toEqual({
      kind: "left",
    });
    expect(play([{ kind: "left" }])).toEqual({ kind: "left" });
  });

  it("stays live through the frame document's one load, in either order with its answer", () => {
    expect(play([{ kind: "loaded" }, { kind: "ready" }]).kind).toBe("live");
    expect(play([{ kind: "ready" }, { kind: "loaded" }]).kind).toBe("live");
    expect(
      play([
        { kind: "loaded" },
        { kind: "ready" },
        { height: 300, kind: "height" },
      ]),
    ).toMatchObject({ height: 300, kind: "live" });
  });

  it("has left on a second load of the frame: another document took it", () => {
    expect(
      play([{ kind: "ready" }, { kind: "loaded" }, { kind: "loaded" }]),
    ).toEqual({ kind: "left" });
    expect(
      play([
        { kind: "loaded" },
        { kind: "ready" },
        { height: 300, kind: "height" },
        { kind: "loaded" },
      ]),
    ).toEqual({ kind: "left" });
    expect(
      play([{ kind: "loaded" }, { kind: "expired" }, { kind: "loaded" }]),
    ).toEqual({ kind: "left" });
  });

  it("never comes back after it left, whatever the frame says next", () => {
    const left = play([{ kind: "ready" }, { kind: "left" }]);
    const later: readonly FrameEvent[] = [
      { kind: "ready" },
      { height: 300, kind: "height" },
      { kind: "loaded" },
      { kind: "expired" },
    ];
    later.forEach((event) => {
      expect(frameReducer(left, event)).toBe(left);
    });
  });
});
