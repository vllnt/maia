import { describe, expect, it } from "vitest";

import type { TurnState } from "../..";

import {
  type Latches,
  NO_LATCHES,
  settledLatches,
  shownTurnOf,
  stopAfter,
  stopOf,
} from "./turn-latch";

const FIRST: TurnState = { kind: "working", turnId: "turn_one" };
const SECOND: TurnState = { kind: "working", turnId: "turn_two" };
const IDLE: TurnState = { kind: "idle" };

/** The latches after a Stop on `turn` the Node answered with `status`. */
const stopped = (turn: TurnState, status: "done" | "failed"): Latches => {
  const stopping = stopAfter(
    stopOf(turn),
    status === "done" ? { status } : { status, text: "Refused." },
  );
  return stopping === undefined ? NO_LATCHES : { ...NO_LATCHES, stopping };
};

describe("a Stop", () => {
  it("ends the turn at once while the Node takes it", () => {
    const latches = { ...NO_LATCHES, stopping: stopOf(FIRST) };
    expect(shownTurnOf(FIRST, latches)).toEqual(IDLE);
  });

  it("comes back for a later turn in the same view", () => {
    const latches = stopped(FIRST, "done");
    expect(shownTurnOf(FIRST, latches)).toEqual(IDLE);
    expect(shownTurnOf(SECOND, latches)).toEqual(SECOND);
  });

  it("comes back once the Node read the turn as ended, even without turn ids", () => {
    const working: TurnState = { kind: "working" };
    const latches = stopped(working, "done");
    expect(shownTurnOf(working, latches)).toEqual(IDLE);
    const settled = settledLatches(IDLE, latches);
    expect(settled).toEqual(NO_LATCHES);
    expect(shownTurnOf(working, settled)).toEqual(working);
  });

  it("shows the turn working again when the Node refused the stop", () => {
    expect(shownTurnOf(FIRST, stopped(FIRST, "failed"))).toEqual(FIRST);
  });

  it("holds while the stop is on its way, whatever the Node reads", () => {
    const latches = { ...NO_LATCHES, stopping: stopOf(FIRST) };
    expect(settledLatches(IDLE, latches)).toBe(latches);
  });
});

describe("an answer", () => {
  it("settles the question at once, and a later question shows again", () => {
    const question: TurnState = { kind: "question", question: "Which?" };
    const answered = { ...NO_LATCHES, answered: true };
    expect(shownTurnOf(question, answered)).toEqual(IDLE);
    const settled = settledLatches(FIRST, answered);
    expect(settled.answered).toBe(false);
    expect(shownTurnOf(question, settled)).toEqual(question);
  });
});
