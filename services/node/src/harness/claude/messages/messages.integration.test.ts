import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import {
  type Conversation,
  run,
  sdkMessage,
  useSessionFixture,
} from "../testing/session-fixture.js";

useSessionFixture();

const settle = (conversation: Conversation, message: string) =>
  conversation
    .prompt({ message, requestId: "claude.turn.1", turnId: "turn_1" })
    .pipe(Effect.flatMap((prompted) => Effect.result(prompted.settled)));

const rejectedWindow = sdkMessage([
  ["rate_limit_info", { resetsAt: 1_791_046_697, status: "rejected" }],
  ["type", "rate_limit_event"],
]);

const assistantError = (error: string) =>
  sdkMessage([
    ["error", error],
    ["message", { content: [] }],
    ["type", "assistant"],
  ]);

describe("Claude Code Session usage limits", () => {
  it("records a rejected subscription window and fails the turn as saturated", async () => {
    const { limits, value } = await run({
      script: {
        beforeResult: [rejectedWindow],
        failed: true,
        subscriptionType: "Claude Max",
      },
      use: (conversation) => settle(conversation, "work"),
    });
    expect(value).toMatchObject({
      failure: {
        code: "saturated",
        usageLimit: {
          replayable: true,
          resetAt: new Date(1_791_046_697 * 1000).toISOString(),
        },
      },
    });
    expect(limits).toEqual([
      {
        connectionId: "connection_claude",
        limitedUntil: new Date(1_791_046_697 * 1000).toISOString(),
      },
    ]);
  });

  it("detects the recorded assistant usage limit without a reset time", async () => {
    // Sanitized metadata from a persisted CLI transcript. The SDK envelope
    // needs an empty message for the test bridge.
    const recordedLimit = sdkMessage([
      ["apiErrorIsTransient", false],
      ["apiErrorStatus", 429],
      ["apiErrorType", "rate_limit_error"],
      ["error", "rate_limit"],
      ["failedResponseHadNoToolCall", true],
      ["isApiErrorMessage", true],
      ["message", { content: [] }],
      ["type", "assistant"],
    ]);
    const { limits, value } = await run({
      script: {
        beforeResult: [recordedLimit],
        failed: true,
        subscriptionType: "Claude Max",
      },
      use: (conversation) => settle(conversation, "work"),
    });
    expect(value).toMatchObject({
      failure: { code: "saturated", usageLimit: { replayable: true } },
    });
    if (value._tag === "Failure")
      expect(value.failure.usageLimit?.resetAt).toBeUndefined();
    expect(limits).toEqual([]);
  });

  it("uses the later authentication failure after a provisional limit", async () => {
    const { value } = await run({
      script: {
        beforeResult: [
          assistantError("rate_limit"),
          assistantError("authentication_failed"),
        ],
        failed: true,
        subscriptionType: "Claude Max",
      },
      use: (conversation) => settle(conversation, "work"),
    });
    expect(value).toMatchObject({ failure: { code: "transport_failed" } });
    if (value._tag === "Failure")
      expect(value.failure.usageLimit).toBeUndefined();
  });

  it.each(["mcp_tool_use", "server_tool_use"])(
    "requires review after an earlier %s action",
    async (type) => {
      const { value } = await run({
        script: {
          beforeResult: [
            sdkMessage([
              ["message", { content: [{ type }] }],
              ["type", "assistant"],
            ]),
            assistantError("rate_limit"),
          ],
          failed: true,
          subscriptionType: "Claude Max",
        },
        use: (conversation) => settle(conversation, "work"),
      });
      expect(value).toMatchObject({
        failure: { code: "saturated", usageLimit: { replayable: false } },
      });
    },
  );

  it.each([
    ["rate_limit", true],
    ["authentication_failed", false],
    ["unknown", false],
    ["model_not_found", false],
  ])(
    "classifies the SDK assistant error %s when the result fails",
    async (error, limited) => {
      const { value } = await run({
        script: {
          beforeResult: [
            sdkMessage([
              ["error", error],
              ["message", { content: [] }],
              ["type", "assistant"],
            ]),
          ],
          failed: true,
          subscriptionType: "Claude Max",
        },
        use: (conversation) => settle(conversation, "work"),
      });
      expect(value).toMatchObject({
        failure: { code: limited ? "saturated" : "transport_failed" },
      });
      if (value._tag === "Failure")
        expect(value.failure.usageLimit !== undefined).toBe(limited);
    },
  );
});
