import { Deferred, Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { TurnContextSource } from "../turn-context/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  activation,
  conversation,
  harness,
  service,
  turn,
} from "./testing/scheduler-fixture.js";

type AttachmentReader =
  ExecutorSessionActivationInput["turns"]["readAttachments"];

/**
 * Runs the queued turns, `turn` by default, whose files come from
 * `readAttachments`, recording each prompt and callback. `turnContext` is the
 * list of sources the turns lead with.
 */
const runWithAttachments = (
  readAttachments: AttachmentReader,
  finishOn: string,
  extra: {
    readonly queued?: readonly (typeof turn)[];
    readonly turnContext?: readonly TurnContextSource[];
  } = {},
): Promise<{
  readonly callbacks: readonly string[];
  readonly prompts: readonly unknown[];
}> =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const state = yield* harness;
        const prompts: unknown[] = [];
        const runtime = yield* service(() =>
          Effect.succeed(
            conversation((input) =>
              Effect.sync(() => {
                prompts.push(input);
                return {
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "seen" }),
                };
              }),
            ),
          ),
        );
        const base = activation(state, finishOn, extra.queued);
        yield* runtime.activateSession({
          ...base,
          ...(extra.turnContext === undefined
            ? {}
            : { turnContext: extra.turnContext }),
          turns: { ...base.turns, readAttachments },
        });
        yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
        return { callbacks: state.callbacks, prompts };
      }),
    ),
  );

describe("shared Session conversation scheduler", () => {
  describe("attachments", () => {
    const stored = {
      content: new Uint8Array(Buffer.from("89504e47", "hex")),
      mediaType: "image/png",
      name: "diagram.png",
    } as const;

    it("hands the files of a turn to the conversation beside its text", async () => {
      const { prompts } = await runWithAttachments(
        (turnId) => Effect.succeed(turnId === turn.id ? [stored] : []),
        "turn.completed",
      );
      expect(prompts).toEqual([
        {
          attachments: [stored],
          message: "review the diff",
          requestId: "executor.turn_executor",
          turnId: "turn_executor",
        },
      ]);
    });

    it("sends a turn without files with no attachments field", async () => {
      const { prompts } = await runWithAttachments(
        () => Effect.succeed([]),
        "turn.completed",
      );
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).not.toHaveProperty("attachments");
    });

    it("sends the files and the due context block in one prompt, the block first", async () => {
      const source: TurnContextSource = {
        name: "instructions",
        read: () =>
          Effect.succeed({ block: "[Project instructions]", revision: "7" }),
      };
      const { prompts } = await runWithAttachments(
        () => Effect.succeed([stored]),
        "turn.completed",
        { turnContext: [source] },
      );
      expect(prompts).toEqual([
        {
          attachments: [stored],
          message: "[Project instructions]\n\nreview the diff",
          requestId: "executor.turn_executor",
          turnId: "turn_executor",
        },
      ]);
    });

    it("leaves the block due when the files of a turn cannot be read", async () => {
      const source: TurnContextSource = {
        name: "instructions",
        read: (delivered) =>
          Effect.succeed(
            delivered === "7"
              ? undefined
              : { block: "[Project instructions]", revision: "7" },
          ),
      };
      const second = { ...turn, id: "turn_second" };
      const { callbacks, prompts } = await runWithAttachments(
        (turnId) =>
          turnId === turn.id
            ? Effect.fail(
                makeNodeRuntimeError(
                  "storage_corrupt",
                  "The stored attachment is unreadable.",
                ),
              )
            : Effect.succeed([stored]),
        "turn.completed",
        { queued: [turn, second], turnContext: [source] },
      );
      expect(callbacks.some((entry) => entry.startsWith("turn.failed:"))).toBe(
        true,
      );
      expect(prompts).toEqual([
        {
          attachments: [stored],
          message: "[Project instructions]\n\nreview the diff",
          requestId: "executor.turn_second",
          turnId: "turn_second",
        },
      ]);
    });

    it("fails the turn without prompting when its files cannot be read", async () => {
      const { callbacks, prompts } = await runWithAttachments(
        () =>
          Effect.fail(
            makeNodeRuntimeError(
              "storage_corrupt",
              "The stored attachment is unreadable.",
            ),
          ),
        "turn.failed",
      );
      expect(prompts).toEqual([]);
      expect(callbacks.some((entry) => entry.startsWith("turn.failed:"))).toBe(
        true,
      );
    });
  });
});
