import { it } from "@effect/vitest";
import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect } from "effect";
import { describe, expect } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import { makeConversationRuntimeService } from "./scheduler.js";
import {
  activation,
  conversation,
  type Harness,
  harness,
  turn,
} from "./testing/scheduler-fixture.js";
import type {
  ConversationWake,
  ConversationWakeSink,
  QueueConversationWake,
} from "./wake.js";

type Prompted = {
  readonly adopt?: string;
  readonly message: string;
  readonly turnId: string;
};

/**
 * Runs one Session whose first turn ends, then reports `wake` from its
 * runtime, and returns the prompts the runtime ran and the ledger's record
 * once the turn that follows ends.
 */
const runWake = (
  wake: ConversationWake,
  refuseFirst = false,
  then?: ConversationWake,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state: Harness = yield* harness;
      const pending: Turn[] = [turn];
      const prompted: Prompted[] = [];
      const queued: string[] = [];
      const sink = yield* Deferred.make<ConversationWakeSink>();
      const queueWake: QueueConversationWake = (reported) =>
        Effect.suspend(() => {
          queued.push(reported.key);
          if (refuseFirst && queued.length === 1)
            return Effect.fail(
              makeNodeRuntimeError("storage_conflict", "full", true),
            );
          const woken: Turn = {
            ...turn,
            id: "turn_wake",
            input: { text: reported.text, type: "text" },
          };
          pending.push(woken);
          return Effect.succeed(woken);
        });
      const base = activation(state, "turn.completed:answered turn_wake", []);
      const input: ExecutorSessionActivationInput = {
        ...base,
        queueWake,
        turns: {
          ...base.turns,
          claimNext: () => Effect.sync(() => pending.shift()),
        },
      };
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: ({ wakes }) =>
              Effect.gen(function* () {
                if (wakes !== undefined) yield* Deferred.succeed(sink, wakes);
                return conversation((request) =>
                  Effect.sync(() => {
                    prompted.push({
                      ...(request.adopt === undefined
                        ? {}
                        : { adopt: request.adopt }),
                      message: request.message,
                      turnId: request.turnId,
                    });
                    return {
                      requestId: request.requestId,
                      settled: Effect.succeed({
                        responseText: `answered ${request.turnId}`,
                      }),
                    };
                  }),
                );
              }),
            runtimeName: "test_executor",
          },
          { requestIdFor: (turnId) => `executor.${turnId}` },
        );
      yield* runtime.activateSession(input);
      const report = yield* Deferred.await(sink);
      report(wake);
      // The runtime's second report of the same event queues nothing more.
      report(wake);
      if (then !== undefined) report(then);
      yield* Deferred.await(state.done);
      return {
        callbacks: state.callbacks.filter((entry) => entry.startsWith("turn.")),
        prompted,
        queued,
      };
    }),
  );

describe("Session self-wake", () => {
  it.effect(
    "queues a wake the runtime reports as a turn and sends its text",
    () =>
      Effect.gen(function* () {
        const result = yield* runWake({
          adopted: false,
          key: "codex:turn_native:exec_1",
          text: "[Maia background wake]\nExit code: 0",
        });
        expect(result.queued).toEqual(["codex:turn_native:exec_1"]);
        expect(result.prompted).toEqual([
          { message: "review the diff", turnId: "turn_executor" },
          {
            message: "[Maia background wake]\nExit code: 0",
            turnId: "turn_wake",
          },
        ]);
        expect(result.callbacks).toEqual([
          "turn.started:executor.turn_executor",
          "turn.completed:answered turn_executor",
          "turn.started:executor.turn_wake",
          "turn.completed:answered turn_wake",
        ]);
      }),
  );

  it.effect(
    "hands an adopted wake's turn the run the runtime already started",
    () =>
      Effect.gen(function* () {
        const result = yield* runWake({
          adopted: true,
          key: "claude:loop-1",
          text: "[Maia background wake]",
        });
        expect(result.prompted.at(-1)).toEqual({
          adopt: "claude:loop-1",
          message: "[Maia background wake]",
          turnId: "turn_wake",
        });
      }),
  );

  it.effect("keeps serving wakes after the Session refuses one", () =>
    Effect.gen(function* () {
      const result = yield* runWake(
        { adopted: false, key: "codex:turn_native:exec_2", text: "refused" },
        true,
        { adopted: false, key: "codex:turn_native:exec_3", text: "wake" },
      );
      expect(result.queued).toEqual([
        "codex:turn_native:exec_2",
        "codex:turn_native:exec_3",
      ]);
      expect(result.prompted.map(({ turnId }) => turnId)).toEqual([
        "turn_executor",
        "turn_wake",
      ]);
    }),
  );
});
