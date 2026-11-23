import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import type { ConversationPromptRun } from "../conversation/index.js";

import { successResult, toolResultFrame } from "./testing/sdk-frames.js";
import {
  type Move,
  run,
  type Seen,
  useSessionFixture,
} from "./testing/session-fixture.js";

useSessionFixture();

const PROMPT = {
  message: "first",
  requestId: "claude.turn.1",
  turnId: "turn_1",
} as const;

/** The running turn's steer, which the Claude adapter always offers. */
const steerOf = (
  prompted: ConversationPromptRun,
): Effect.Effect<void, NodeRuntimeError> =>
  prompted.steer === undefined
    ? Effect.die("The Claude adapter has no steer.")
    : prompted.steer("second");

/** Runs one turn, steers it at once and settles it, against a Claude that plays these moves. */
const steered = async (moves: readonly Move[]) => {
  const seen: Seen = { interrupts: 0, taken: [] };
  const { value } = await run({
    script: { moves, seen, subscriptionType: "Claude Max" },
    use: (conversation) =>
      conversation
        .prompt(PROMPT)
        .pipe(
          Effect.flatMap((prompted) =>
            steerOf(prompted).pipe(
              Effect.andThen(Effect.result(prompted.settled)),
            ),
          ),
        ),
  });
  return { seen, value };
};

describe("Claude Code native steer", () => {
  it("hands the message to the running turn, which settles once with the steered answer and is never interrupted", async () => {
    const { seen, value } = await steered([
      "take",
      toolResultFrame,
      "take",
      successResult("SECOND", 20),
    ]);
    expect(value).toMatchObject({
      success: {
        responseText: "SECOND",
        tokenUsage: { inputTokens: 20, outputTokens: 3 },
      },
    });
    expect(seen).toEqual({ interrupts: 0, taken: ["first", "second"] });
  });

  it("keeps the turn running through the result of the loop that ended before Claude took the steer", async () => {
    const { seen, value } = await steered([
      "take",
      "await",
      successResult("FIRST", 10),
      "echo",
      successResult("SECOND", 20),
    ]);
    expect(value).toMatchObject({
      success: { responseText: "SECOND", tokenUsage: { inputTokens: 20 } },
    });
    expect(seen).toEqual({ interrupts: 0, taken: ["first", "second"] });
  });

  it("refuses a steer for a turn that settled or that Maia interrupted", async () => {
    const seen: Seen = { interrupts: 0, taken: [] };
    const { value } = await run({
      script: {
        moves: ["take", successResult("DONE", 10), "take"],
        seen,
        subscriptionType: "Claude Max",
      },
      use: (conversation) =>
        Effect.gen(function* () {
          const done = yield* conversation.prompt(PROMPT);
          yield* done.settled;
          const afterSettled = yield* Effect.flip(steerOf(done));
          const running = yield* conversation.prompt({
            ...PROMPT,
            requestId: "claude.turn.2",
            turnId: "turn_2",
          });
          yield* running.interrupt ?? Effect.void;
          const afterInterrupt = yield* Effect.flip(steerOf(running));
          return { afterInterrupt, afterSettled };
        }),
    });
    const refusal = {
      code: "storage_conflict",
      message: "The Claude turn is not running.",
      retryable: false,
    };
    expect(value.afterSettled).toMatchObject(refusal);
    expect(value.afterInterrupt).toMatchObject(refusal);
    expect(seen.interrupts).toBe(1);
  });
});
