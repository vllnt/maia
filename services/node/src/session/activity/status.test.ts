import { describe, expect, it } from "vitest";

import { type StatusFacts, statusOf } from "./index.js";

const idleFacts: StatusFacts = {
  hasActiveTurn: false,
  state: "idle",
};

const statusFor = (facts: Partial<StatusFacts>) =>
  statusOf({ ...idleFacts, ...facts });

describe("statusOf", () => {
  it.each([
    ["stopped", "ended"],
    ["stopping", "ended"],
    ["failed", "error"],
    ["starting", "starting"],
    ["recovering", "starting"],
  ] as const)(
    "reports a %s Session as %s whatever else is true",
    (state, expected) => {
      expect(
        statusFor({
          hasActiveTurn: true,
          latestTurnState: "completed",
          prompt: { approvalId: "approval_1", question: true },
          state,
        }),
      ).toEqual({ status: expected });
    },
  );

  it.each([
    ["compacting", "compacting"],
    ["rate_limited", "rate_limited"],
    ["thinking", "unknown"],
  ] as const)(
    "reports the running turn's %s signal as %s, after a prompt and before working",
    (signal, expected) => {
      expect(statusFor({ hasActiveTurn: true, signal })).toEqual({
        status: expected,
      });
      expect(
        statusFor({
          hasActiveTurn: true,
          prompt: { approvalId: "approval_1", question: false },
          signal,
        }),
      ).toEqual({ approvalId: "approval_1", status: "approval" });
      expect(
        statusFor({ hasActiveTurn: true, signal, state: "stopped" }),
      ).toEqual({ status: "ended" });
    },
  );

  it("puts a prompt before a turn", () => {
    expect(
      statusFor({
        hasActiveTurn: true,
        prompt: { approvalId: "approval_1", question: true },
      }),
    ).toEqual({ approvalId: "approval_1", status: "question" });
    expect(
      statusFor({
        prompt: { approvalId: "approval_2", question: false },
        state: "waiting-approval",
      }),
    ).toEqual({ approvalId: "approval_2", status: "approval" });
  });

  it.each([
    [true, undefined, "working"],
    [true, "completed", "working"],
    [false, undefined, "idle"],
    [false, "completed", "done"],
    [false, "failed", "error"],
    [false, "interrupted", "idle"],
    [false, "outcome-unknown", "idle"],
  ] as const)(
    "reads an active turn %s with a latest turn of %s as %s",
    (hasActiveTurn, latestTurnState, expected) => {
      expect(
        statusFor({
          hasActiveTurn,
          ...(latestTurnState === undefined ? {} : { latestTurnState }),
        }).status,
      ).toBe(expected);
    },
  );

  it("keeps a Session working, not done or waiting, while a job it marked still runs", () => {
    expect(
      statusFor({ backgroundWait: true, latestTurnState: "completed" }).status,
    ).toBe("working");
    expect(
      statusFor({ armedTriggers: true, backgroundWait: true }).status,
    ).toBe("working");
    expect(statusFor({ armedTriggers: true }).status).toBe("waiting");
    expect(
      statusFor({
        backgroundWait: true,
        prompt: { approvalId: "approval_1", question: true },
      }),
    ).toEqual({ approvalId: "approval_1", status: "question" });
  });

  it("treats a Session that is interrupted or waiting on approval as usable", () => {
    expect(statusFor({ state: "interrupted" }).status).toBe("idle");
    expect(statusFor({ hasActiveTurn: true, state: "running" }).status).toBe(
      "working",
    );
  });
});
