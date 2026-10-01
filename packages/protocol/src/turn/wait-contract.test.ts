import { describe, expect, it } from "vitest";

import {
  localNodeRequestPayloadSchema,
  localNodeSuccessResultSchema,
} from "../local-node/index.js";

import { MAX_TURN_WAIT_IDS, MAX_TURN_WAIT_MILLISECONDS } from "./policy.js";
import {
  turnWaitParametersSchema,
  turnWaitResultSchema,
} from "./wait-contract.js";

const settled = {
  id: "turn_01",
  revision: "4",
  sessionId: "session_01",
  state: "completed",
  updatedAt: "2026-09-30T08:05:00.000Z",
} as const;

describe("turn.wait protocol", () => {
  it("accepts a bounded wait for all or any of up to 16 turns", () => {
    expect(
      turnWaitParametersSchema.safeParse({
        mode: "any",
        turnIds: ["turn_01", "turn_02"],
        waitMilliseconds: MAX_TURN_WAIT_MILLISECONDS,
      }).success,
    ).toBe(true);
    const result = {
      method: "turn.wait",
      satisfied: false,
      turns: [
        settled,
        {
          ...settled,
          failureReason: "runtime_failed",
          id: "turn_02",
          state: "failed",
        },
      ],
    };
    expect(turnWaitResultSchema.safeParse(result).success).toBe(true);
    expect(localNodeSuccessResultSchema.safeParse(result).success).toBe(true);
    expect(
      localNodeRequestPayloadSchema.safeParse({
        method: "turn.wait",
        parameters: { mode: "all", turnIds: ["turn_01"], waitMilliseconds: 0 },
      }).success,
    ).toBe(true);
  });

  it("rejects empty or oversized id lists, long waits, unknown modes and content", () => {
    const base = { mode: "all", turnIds: ["turn_01"], waitMilliseconds: 1000 };
    const invalid = [
      { ...base, turnIds: [] },
      {
        ...base,
        turnIds: Array.from(
          { length: MAX_TURN_WAIT_IDS + 1 },
          (_, index) => `turn_${String(index)}`,
        ),
      },
      { ...base, waitMilliseconds: MAX_TURN_WAIT_MILLISECONDS + 1 },
      { ...base, waitMilliseconds: -1 },
      { ...base, mode: "first" },
    ];
    expect(
      invalid.map((value) => turnWaitParametersSchema.safeParse(value).success),
    ).toEqual(invalid.map(() => false));
    expect(
      turnWaitResultSchema.safeParse({
        method: "turn.wait",
        satisfied: true,
        turns: [{ ...settled, responseText: "the answer" }],
      }).success,
    ).toBe(false);
  });
});
