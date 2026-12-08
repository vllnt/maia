import { describe, expect, it } from "vitest";

import { sessionEventSchema } from "./contract.js";

const compactedEvent = (payload: Record<string, unknown>) => ({
  commandId: "command_turn",
  eventType: "turn.compacted",
  globalCursor: "12",
  payload: { turnId: "turn_01", ...payload },
  recordedAt: "2026-12-08T04:33:00.000Z",
  schemaVersion: 4,
  sessionCursor: "7",
  sessionId: "session_01",
});

describe("turn.compacted event", () => {
  it.each([
    { tokensAfter: 63_000, tokensBefore: 274_000, trigger: "auto" },
    { trigger: "manual" },
  ])("carries the trigger and the token counts reported: %o", (payload) => {
    const event = compactedEvent(payload);
    expect(sessionEventSchema.parse(event)).toEqual(event);
  });

  it.each([
    {},
    { trigger: "context" },
    { tokensBefore: -1, trigger: "auto" },
    { tokensAfter: 1.5, trigger: "auto" },
    { tokensBefore: "274000", trigger: "auto" },
  ])(
    "refuses a payload without a known trigger or whole token counts: %o",
    (payload) => {
      expect(
        sessionEventSchema.safeParse(compactedEvent(payload)).success,
      ).toBe(false);
    },
  );
});
