import { describe, expect, it } from "vitest";

import {
  DECLINE_PLACEHOLDER,
  declineHintOf,
  declineStepOf,
  FEEDBACK_TOO_LONG,
} from "./decline";
import { ANSWER_PLACEHOLDER, placeholderOf } from "./send-intent";

describe("declining an approval with feedback", () => {
  it("invites feedback while an approval waits, and the usual words otherwise", () => {
    const turn = { kind: "question", question: "Run it?" } as const;
    expect(DECLINE_PLACEHOLDER).toBe("Send feedback to decline this request");
    expect(placeholderOf(turn, "queue", true)).toBe(DECLINE_PLACEHOLDER);
    expect(placeholderOf(turn)).toBe(ANSWER_PLACEHOLDER);
  });

  it("declines with the trimmed text and sends no message", () => {
    expect(declineStepOf("  Use a branch first.  ", true)).toStrictEqual({
      kind: "decline",
      reason: "Use a branch first.",
    });
  });

  it("sends as usual with no approval to decline or no text", () => {
    expect(declineStepOf("Use a branch first.", false)).toStrictEqual({
      kind: "send",
    });
    expect(declineStepOf("   ", true)).toStrictEqual({ kind: "send" });
  });

  it("refuses feedback over 1024 UTF-8 bytes and says why, counting bytes, not characters", () => {
    expect(declineStepOf("a".repeat(1024), true).kind).toBe("decline");
    expect(declineStepOf("a".repeat(1025), true)).toStrictEqual({
      kind: "too-long",
    });
    expect(declineStepOf("é".repeat(513), true).kind).toBe("too-long");
    expect(declineHintOf("é".repeat(513), true)).toBe(FEEDBACK_TOO_LONG);
    expect(FEEDBACK_TOO_LONG).toContain("1024 bytes");
    expect(declineHintOf("é".repeat(513), false)).toBeUndefined();
    expect(declineHintOf("Fine.", true)).toBeUndefined();
  });
});
