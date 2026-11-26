import { describe, expect, it } from "vitest";

import {
  DRIFT_MIN_WORK_ITEMS,
  DRIFT_NO_PROGRESS_AFTER_MILLISECONDS,
  DRIFT_STALL_AFTER_MILLISECONDS,
  DRIFT_WAITING_AFTER_MILLISECONDS,
  type DriftFacts,
  evaluateDrift,
} from "./rules.js";

const goal = (facts: Partial<DriftFacts> = {}): DriftFacts => ({
  busy: false,
  goalChangedAt: 0,
  holderId: "session_a",
  openLines: 1,
  prompts: [],
  workSinceGoalChange: 0,
  ...facts,
});

const evaluate = (facts: DriftFacts, now: number, watchingSince = 0) =>
  evaluateDrift([facts], now, watchingSince).map(
    ({ kind, rule, sessionId }) => `${sessionId}:${kind}:${rule}`,
  );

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

  it("never stalls a goal with a turn queued or running, or before the Node watched for the threshold", () => {
    const later = 10 * DRIFT_STALL_AFTER_MILLISECONDS;
    expect(evaluate(goal({ busy: true }), later)).toEqual([]);
    expect(evaluate(goal(), later, later - 1)).toEqual([]);
  });

  it("raises waiting, not a stall, for a prompt open past its threshold", () => {
    const prompt = {
      openedAt: 0,
      promptId: "approval_b",
      sessionId: "session_b",
    };
    const waiting = goal({ prompts: [prompt] });
    expect(evaluate(waiting, DRIFT_WAITING_AFTER_MILLISECONDS - 1)).toEqual([]);
    expect(evaluate(waiting, 10 * DRIFT_STALL_AFTER_MILLISECONDS)).toEqual([
      "session_b:waiting:W1",
    ]);
  });

  it("raises drift for busy work without progress on an open line, and not without the work or a line", () => {
    const working = goal({
      busy: true,
      workSinceGoalChange: DRIFT_MIN_WORK_ITEMS,
    });
    const now = DRIFT_NO_PROGRESS_AFTER_MILLISECONDS;
    expect(evaluate(working, now - 1)).toEqual([]);
    expect(evaluate(working, now)).toEqual(["session_a:drift:D1"]);
    expect(
      evaluate(
        { ...working, workSinceGoalChange: DRIFT_MIN_WORK_ITEMS - 1 },
        now,
      ),
    ).toEqual([]);
    expect(evaluate({ ...working, openLines: 0 }, now)).toEqual([]);
  });

  it("reports one finding per Session and kind, in a stable order", () => {
    const prompt = {
      openedAt: 0,
      promptId: "approval_b",
      sessionId: "session_b",
    };
    const parent = goal({ busy: true, prompts: [prompt] });
    const child = goal({
      busy: true,
      holderId: "session_b",
      prompts: [prompt],
    });
    expect(
      evaluateDrift([child, parent], DRIFT_WAITING_AFTER_MILLISECONDS, 0),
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
