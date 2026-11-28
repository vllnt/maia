import { describe, expect, it } from "vitest";

import {
  DRIFT_MIN_WORK_ITEMS,
  DRIFT_NO_PROGRESS_AFTER_MILLISECONDS,
  DRIFT_STALL_AFTER_MILLISECONDS,
  DRIFT_STALL_ITEM_QUIET_MILLISECONDS,
  DRIFT_SWEEP_INTERVAL_MILLISECONDS,
  DRIFT_WAITING_AFTER_MILLISECONDS,
  type DriftFacts,
  evaluateDrift,
} from "./rules.js";

const MINUTE = 60_000;

const goal = (facts: Partial<DriftFacts> = {}): DriftFacts => ({
  busy: false,
  holderId: "session_a",
  openLines: 1,
  progressAt: 0,
  prompts: [],
  workSinceProgress: 0,
  ...facts,
});

const evaluate = (facts: DriftFacts, now: number) =>
  evaluateDrift([facts], now).map(
    ({ kind, rule, sessionId }) => `${sessionId}:${kind}:${rule}`,
  );

const prompt = {
  openedAt: 0,
  promptId: "approval_b",
  sessionId: "session_b",
};

describe("the drift rules", () => {
  it("raises a stall once a quiet goal reaches the threshold, and not a moment before", () => {
    const quiet = goal({ lastActivityAt: 1000 });
    expect(evaluate(quiet, 1000 + DRIFT_STALL_AFTER_MILLISECONDS - 1)).toEqual(
      [],
    );
    expect(evaluate(quiet, 1000 + DRIFT_STALL_AFTER_MILLISECONDS)).toEqual([
      "session_a:stall:S1",
    ]);
  });

  it("counts quiet time from the last record or the last progress alone, whenever the Node started", () => {
    const later = 10 * DRIFT_STALL_AFTER_MILLISECONDS;
    expect(evaluate(goal(), later)).toEqual(["session_a:stall:S1"]);
    expect(evaluate(goal({ lastActivityAt: later - 1 }), later)).toEqual([]);
    expect(evaluate(goal({ progressAt: later - 1 }), later)).toEqual([]);
  });

  it("never stalls a goal with a turn queued or running before the 60-minute mark", () => {
    const busy = goal({ busy: true, lastActivityAt: 0 });
    expect(evaluate(busy, 10 * DRIFT_STALL_AFTER_MILLISECONDS)).toEqual([]);
    expect(evaluate(busy, 60 * MINUTE - 1)).toEqual([]);
  });

  it("raises a stall under its own rule once a running turn stays silent for 60 minutes", () => {
    const silent = goal({ busy: true, lastActivityAt: 2 * MINUTE });
    expect(evaluate(silent, 62 * MINUTE - 1)).toEqual([]);
    expect(evaluate(silent, 62 * MINUTE)).toEqual(["session_a:stall:S2"]);
    expect(
      evaluate({ ...silent, progressAt: 30 * MINUTE }, 62 * MINUTE),
    ).toEqual([]);
    expect(
      evaluate(
        { ...silent, prompts: [{ ...prompt, openedAt: 61 * MINUTE }] },
        62 * MINUTE,
      ),
    ).toEqual([]);
  });

  it("raises waiting, not a stall, for a prompt open past its threshold", () => {
    const waiting = goal({ prompts: [prompt] });
    expect(evaluate(waiting, DRIFT_WAITING_AFTER_MILLISECONDS - 1)).toEqual([]);
    expect(evaluate(waiting, 10 * DRIFT_STALL_AFTER_MILLISECONDS)).toEqual([
      "session_b:waiting:W1",
    ]);
  });

  it("raises drift for busy work without progress on an open line, and not without the work or a line", () => {
    const working = goal({
      busy: true,
      lastActivityAt: DRIFT_NO_PROGRESS_AFTER_MILLISECONDS - 1,
      workSinceProgress: DRIFT_MIN_WORK_ITEMS,
    });
    const now = DRIFT_NO_PROGRESS_AFTER_MILLISECONDS;
    expect(evaluate(working, now - 1)).toEqual([]);
    expect(evaluate(working, now)).toEqual(["session_a:drift:D1"]);
    expect(
      evaluate(
        { ...working, workSinceProgress: DRIFT_MIN_WORK_ITEMS - 1 },
        now,
      ),
    ).toEqual([]);
    expect(evaluate({ ...working, openLines: 0 }, now)).toEqual([]);
  });

  it("holds each threshold at its declared value: 2 minutes, 3 minutes, 60 minutes and 20 work items", () => {
    const waiting = goal({ busy: true, lastActivityAt: 0, prompts: [prompt] });
    expect(evaluate(waiting, 2 * MINUTE - 1)).toEqual([]);
    expect(evaluate(waiting, 2 * MINUTE)).toEqual(["session_b:waiting:W1"]);

    const quiet = goal({ lastActivityAt: 0 });
    expect(evaluate(quiet, 3 * MINUTE - 1)).toEqual([]);
    expect(evaluate(quiet, 3 * MINUTE)).toEqual(["session_a:stall:S1"]);

    const working = goal({
      busy: true,
      lastActivityAt: 60 * MINUTE - 1,
      workSinceProgress: 20,
    });
    expect(evaluate(working, 60 * MINUTE - 1)).toEqual([]);
    expect(evaluate(working, 60 * MINUTE)).toEqual(["session_a:drift:D1"]);
    expect(
      evaluate({ ...working, workSinceProgress: 19 }, 60 * MINUTE),
    ).toEqual([]);

    expect(DRIFT_SWEEP_INTERVAL_MILLISECONDS).toBe(MINUTE);
    expect(DRIFT_STALL_ITEM_QUIET_MILLISECONDS).toBe(30 * MINUTE);
    expect(DRIFT_MIN_WORK_ITEMS).toBe(20);
  });

  it("keeps each threshold plus one sweep within 5 minutes of its trigger", () => {
    [DRIFT_WAITING_AFTER_MILLISECONDS, DRIFT_STALL_AFTER_MILLISECONDS].forEach(
      (threshold) => {
        expect(
          threshold + DRIFT_SWEEP_INTERVAL_MILLISECONDS,
        ).toBeLessThanOrEqual(5 * MINUTE);
      },
    );
  });

  it("reports one finding per Session and kind, in a stable order", () => {
    const parent = goal({ busy: true, prompts: [prompt] });
    const child = goal({
      busy: true,
      holderId: "session_b",
      prompts: [prompt],
    });
    expect(
      evaluateDrift([child, parent], DRIFT_WAITING_AFTER_MILLISECONDS),
    ).toEqual([
      {
        holderId: "session_a",
        kind: "waiting",
        rule: "W1",
        sessionId: "session_b",
      },
    ]);
  });
});
