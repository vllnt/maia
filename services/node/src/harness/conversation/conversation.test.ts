import { Deferred, Effect } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { TurnContextSource } from "../turn-context/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  declineFeedbackMessage,
  type WorkerApprovalOutcome,
} from "./observation/index.js";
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
    readonly isCommandLine?: (text: string) => boolean;
    readonly queued?: readonly (typeof turn)[];
    readonly readSettings?: ExecutorSessionActivationInput["turns"]["readSettings"];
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
          ...(extra.isCommandLine === undefined
            ? {}
            : { isCommandLine: extra.isCommandLine }),
          ...(extra.turnContext === undefined
            ? {}
            : { turnContext: extra.turnContext }),
          turns: {
            ...base.turns,
            readAttachments,
            ...(extra.readSettings === undefined
              ? {}
              : { readSettings: extra.readSettings }),
          },
        });
        yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
        return { callbacks: state.callbacks, prompts };
      }),
    ),
  );

/** The test's one declared command: `/goal`. */
const isGoalLine = (text: string) => text.startsWith("/goal");

describe("shared Session conversation scheduler", () => {
  describe("model and effort", () => {
    it("hands each turn the model and effort the Session holds as it dispatches", async () => {
      const second = { ...turn, id: "turn_second" };
      const held = [
        { effort: "high", model: "model-a" },
        { effort: "low", model: "model-b" },
      ] as const;
      let reads = 0;
      const { prompts } = await runWithAttachments(
        () => Effect.succeed([]),
        "turn.started:executor.turn_second",
        {
          queued: [turn, second],
          readSettings: Effect.sync(() => held[reads++]),
        },
      );
      expect(prompts).toMatchObject([
        { settings: held[0], turnId: turn.id },
        { settings: held[1], turnId: second.id },
      ]);
    });

    it("sends no settings field when the Session holds none", async () => {
      const { prompts } = await runWithAttachments(
        () => Effect.succeed([]),
        "turn.completed",
        { readSettings: Effect.undefined },
      );
      expect(prompts[0]).not.toHaveProperty("settings");
    });

    it("dispatches the settings snapshot captured on the claimed turn even if live settings changed after claim", async () => {
      const claimed = {
        ...turn,
        settings: { effort: "high", model: "model-claimed" },
      } as const;
      const { prompts } = await runWithAttachments(
        () => Effect.succeed([]),
        "turn.completed",
        {
          queued: [claimed],
          readSettings: Effect.succeed({
            effort: "low",
            model: "model-live-edited",
          }),
        },
      );
      expect(prompts).toMatchObject([
        {
          settings: { effort: "high", model: "model-claimed" },
          turnId: claimed.id,
        },
      ]);
    });
  });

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

    it("sends a declared command line alone, and an undeclared /word after the due block", async () => {
      const source: TurnContextSource = {
        name: "goal",
        read: () => Effect.succeed({ block: "[Goal]", revision: "2" }),
      };
      const sent = (text: string) =>
        runWithAttachments(() => Effect.succeed([]), "turn.completed", {
          isCommandLine: isGoalLine,
          queued: [{ ...turn, input: { text, type: "text" } }],
          turnContext: [source],
        }).then(({ prompts }) => prompts);
      expect(await sent("/goal clear")).toMatchObject([
        { message: "/goal clear" },
      ]);
      expect(await sent("/plan the release")).toMatchObject([
        { message: "[Goal]\n\n/plan the release" },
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

describe("decline feedback", () => {
  it("hands the person's words over for a decline that carries them alone", () => {
    const outcomes: readonly (undefined | WorkerApprovalOutcome)[] = [
      {
        decision: "deny",
        feedback: "Use the staging Node.",
        reason: "Use the staging Node.",
      },
      { decision: "deny", reason: "No person answered in time." },
      { decision: "approve", forSession: false },
      undefined,
    ];
    expect(outcomes.map(declineFeedbackMessage)).toEqual([
      "I declined that request. My feedback: Use the staging Node.",
      undefined,
      undefined,
      undefined,
    ]);
  });
});
