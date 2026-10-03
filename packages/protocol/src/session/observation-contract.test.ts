import { describe, expect, it } from "vitest";

import {
  sessionObserveParametersSchema,
  sessionObserveResultSchema,
} from "./observation-contract.js";

const runtime = {
  activity: {
    declinedRequests: 0,
    eventCount: 42,
    idleMilliseconds: 1200,
    lastEventAt: "2026-09-29T20:45:07.000Z",
    lastEventKind: "item/started:commandExecution",
  },
  health: "working",
  process: {
    cpuTimeMilliseconds: 830,
    processCount: 3,
    rssBytes: 104_857_600,
  },
  runtime: "codex-cli",
  runtimeThreadId: "thread_01",
  startedAt: "2026-09-29T20:44:55.000Z",
  turn: {
    elapsedMilliseconds: 4000,
    runtimeTurnId: "codex.turn.abc",
    startedAt: "2026-09-29T20:45:06.000Z",
    turnId: "turn_01",
  },
} as const;

const result = {
  items: [
    { runtime, sessionId: "session_live" },
    { sessionId: "session_parked" },
  ],
  method: "session.observe",
  observedAt: "2026-09-29T20:45:08.200Z",
  stallAfterSeconds: 180,
} as const;

const withAttention = (attention: unknown) => ({
  ...result,
  items: [{ attention, sessionId: "session_parked" }],
});

describe("Session observation protocol", () => {
  it("accepts every live session, explicit ids and a bounded stall window", () => {
    expect(sessionObserveParametersSchema.safeParse({}).success).toBe(true);
    expect(
      sessionObserveParametersSchema.safeParse({
        sessionIds: ["session_01", "session_02"],
        stallAfterSeconds: 60,
      }).success,
    ).toBe(true);
    expect(sessionObserveResultSchema.safeParse(result).success).toBe(true);
  });

  it("rejects empty or oversized id lists, out-of-range windows and excess fields", () => {
    const invalid = [
      { sessionIds: [] },
      {
        sessionIds: Array.from(
          { length: 33 },
          (_, index) => `session_${String(index)}`,
        ),
      },
      { stallAfterSeconds: 9 },
      { stallAfterSeconds: 86_401 },
      { stallAfterSeconds: 1.5 },
      { verbose: true },
    ];
    expect(
      invalid.map(
        (parameters) =>
          sessionObserveParametersSchema.safeParse(parameters).success,
      ),
    ).toEqual(invalid.map(() => false));
  });

  it("rejects fabricated health, negative measurements and runtime content", () => {
    const withRuntime = (patch: Record<string, unknown>) => ({
      ...result,
      items: [{ runtime: { ...runtime, ...patch }, sessionId: "session_live" }],
    });
    const invalid = [
      withRuntime({ health: "blocked" }),
      withRuntime({ runtime: "gemini" }),
      withRuntime({ process: { ...runtime.process, rssBytes: -1 } }),
      withRuntime({ activity: { ...runtime.activity, lastEventKind: "" } }),
      withRuntime({ turn: JSON.parse("null") as unknown }),
      withRuntime({ responseText: "model output" }),
      { ...result, stallAfterSeconds: 0 },
    ];
    expect(
      invalid.map(
        (value) => sessionObserveResultSchema.safeParse(value).success,
      ),
    ).toEqual(invalid.map(() => false));
  });

  it("carries one attention value per Session and rejects invented ones", () => {
    [
      "failed",
      "approval_pending",
      "question",
      "turn_failed",
      "stalled",
      "settled_unreviewed",
    ].forEach((attention) => {
      expect(
        sessionObserveResultSchema.safeParse(withAttention(attention)).success,
      ).toBe(true);
    });
    ["blocked", "", "idle"].forEach((attention) => {
      expect(
        sessionObserveResultSchema.safeParse(withAttention(attention)).success,
      ).toBe(false);
    });
  });
});
