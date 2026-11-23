import { it as effectIt } from "@effect/vitest";
import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import { goalDeliveryFor, type GoalRecord } from "../../goal/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  makeConversationRuntimeService,
  type SessionConversation,
} from "./scheduler.js";

const queuedTurn = (id: string): Turn => ({
  createdAt: "2026-01-01T00:00:00.000Z",
  id,
  input: { text: "review the diff", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_executor",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
});

const goalRecord = (revision: string, text?: string): GoalRecord => ({
  goal:
    text === undefined
      ? undefined
      : {
          digest: `sha256:${"a".repeat(64)}`,
          revision,
          sessionId: "session_executor",
          setAt: "2026-11-22T10:00:00.000Z",
          text,
        },
  revision,
  sessionId: "session_executor",
});

const block = (revision: string, text: string) =>
  `<maia-goal revision="${revision}">\n${text}\n</maia-goal>`;
const cleared = (revision: string) =>
  `<maia-goal revision="${revision}" cleared="true"></maia-goal>`;

/** The goal hook of a Session whose goal this reference holds. */
const goalHook =
  (
    goal: Ref.Ref<GoalRecord | undefined>,
  ): NonNullable<ExecutorSessionActivationInput["goalDelivery"]> =>
  (delivered) =>
    Effect.map(Ref.get(goal), (record) => goalDeliveryFor(record, delivered));

type GoalRun = {
  readonly callbacks: readonly string[];
  readonly messages: readonly string[];
  readonly turns: readonly Turn[];
};

/**
 * Runs one turn per step through the scheduler, each after its step, and
 * records the message each reaches the runtime with. A step changes the goal,
 * as an operator's goal command would between two turns.
 */
const runTurns = (input: {
  readonly executor?: "claude-code" | "codex-cli";
  readonly goal?: Ref.Ref<GoalRecord | undefined>;
  readonly hook?: NonNullable<ExecutorSessionActivationInput["goalDelivery"]>;
  readonly prompt?: (message: string) => Effect.Effect<void, NodeRuntimeError>;
  readonly steps: readonly Effect.Effect<void>[];
}): Effect.Effect<GoalRun, NodeRuntimeError> =>
  Effect.scoped(
    Effect.gen(function* () {
      const done = yield* Deferred.make<true>();
      const callbacks: string[] = [];
      const messages: string[] = [];
      const record = (entry: string) =>
        Effect.sync(() => {
          callbacks.push(entry);
        });
      const turns = input.steps.map((_, index) =>
        queuedTurn(`turn_${String(index + 1)}`),
      );
      const pending = [...turns];
      const steps = [...input.steps];
      const goalDelivery =
        input.hook ??
        (input.goal === undefined ? undefined : goalHook(input.goal));
      const prompted = (message: string) =>
        (input.prompt?.(message) ?? Effect.void).pipe(
          Effect.tap(() => Effect.sync(() => messages.push(message))),
        );
      const conversation: SessionConversation = {
        binding: {
          runtimeSessionId: "thread_01",
          runtimeThreadId: "thread_01",
        },
        failure: Effect.never,
        prompt: (run) =>
          prompted(run.message).pipe(
            Effect.as({
              requestId: run.requestId,
              settled: Effect.succeed({ responseText: "done" }),
            }),
          ),
      };
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: () => Effect.succeed(conversation),
            runtimeName: "test_executor",
          },
          { requestIdFor: (turnId) => `executor.${turnId}` },
        );
      yield* runtime.activateSession({
        access: "read",
        activationAttemptId: "launching:attempt_executor",
        commandId: "command_executor",
        executor: {
          connectionId: "connection_01",
          kind: input.executor ?? "codex-cli",
        },
        ...(goalDelivery === undefined ? {} : { goalDelivery }),
        nodePrivateRoot: "/private/maia",
        onFailed: (reason) => record(`activation.failed:${reason}`),
        onStarted: (binding) =>
          record(`activation.started:${binding.runtimeThreadId}`),
        request: { kind: "start" },
        runtimeDirectory: "/private/run/maia/0000000000000000",
        sessionId: "session_executor",
        turns: {
          beforeDispatch: () => Effect.void,
          claimNext: () =>
            (steps.shift() ?? Effect.void).pipe(
              Effect.andThen(() => {
                const next = pending.shift();
                return next === undefined
                  ? Deferred.succeed(done, true).pipe(Effect.as(next))
                  : Effect.succeed(next);
              }),
            ),
          onCompleted: ({ responseText }) =>
            record(`turn.completed:${responseText}`),
          onFailed: ({ reason, state }) =>
            record(`turn.failed:${reason}:${state}`),
          onInterrupted: () => record("turn.interrupted"),
          onStarted: ({ runtimeTurnId }) =>
            record(`turn.started:${runtimeTurnId}`),
        },
        workingDirectory: "/repositories/executor",
        workspaceId: "workspace_executor",
      });
      yield* Deferred.await(done).pipe(
        Effect.timeout("2 seconds"),
        Effect.orDie,
      );
      return { callbacks, messages, turns };
    }),
  );

describe("the goal block of a turn", () => {
  effectIt.effect(
    "leads the first turn, then only a changed revision, then one cleared block",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const change = (record: GoalRecord) => Ref.set(goal, record);
        const run = yield* runTurns({
          goal,
          steps: [
            Effect.void,
            Effect.void,
            change(goalRecord("2", "Ship the slice and its docs.")),
            change(goalRecord("3")),
            Effect.void,
            change(goalRecord("4", "Start again.")),
          ],
        });
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
          "review the diff",
          `${block("2", "Ship the slice and its docs.")}\n\nreview the diff`,
          `${cleared("3")}\n\nreview the diff`,
          "review the diff",
          `${block("4", "Start again.")}\n\nreview the diff`,
        ]);
        expect(run.turns.map((stored) => stored.input.text)).toEqual(
          Array.from({ length: 6 }, () => "review the diff"),
        );
      }),
  );

  effectIt.effect(
    "sends the turn text unchanged when the Session never had a goal",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({
          hook: () => Effect.succeed(goalDeliveryFor()),
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual(["review the diff", "review the diff"]);
      }),
  );

  effectIt.effect(
    "sends the turn text unchanged when the activation carries no goal hook",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({ steps: [Effect.void] });
        expect(run.messages).toEqual(["review the diff"]);
      }),
  );

  effectIt.effect.each(["claude-code", "codex-cli"] as const)(
    "delivers to a %s activation alike",
    (executor) =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        const run = yield* runTurns({
          executor,
          goal,
          steps: [Effect.void, Effect.void],
        });
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
          "review the diff",
        ]);
      }),
  );

  effectIt.effect(
    "counts a revision as delivered only once the runtime accepted the prompt",
    () =>
      Effect.gen(function* () {
        const goal = yield* Ref.make<GoalRecord | undefined>(
          goalRecord("1", "Ship the slice."),
        );
        let refusals = 1;
        const run = yield* runTurns({
          goal,
          prompt: () =>
            Effect.suspend(() =>
              refusals-- > 0
                ? Effect.fail(
                    makeNodeRuntimeError("command_not_implemented", "Refused."),
                  )
                : Effect.void,
            ),
          steps: [Effect.void, Effect.void],
        });
        expect(run.callbacks).toContain("turn.failed:turn_rejected:failed");
        expect(run.messages).toEqual([
          `${block("1", "Ship the slice.")}\n\nreview the diff`,
        ]);
      }),
  );

  effectIt.effect(
    "fails the turn, and sends nothing, when the goal cannot be read",
    () =>
      Effect.gen(function* () {
        const run = yield* runTurns({
          hook: () =>
            Effect.fail(
              makeNodeRuntimeError("storage_failed", "The goal is unreadable."),
            ),
          steps: [Effect.void],
        });
        expect(run.messages).toEqual([]);
        expect(run.callbacks).toContain(
          "turn.failed:runtime_exited:outcome-unknown",
        );
      }),
  );

  effectIt.effect("redelivers the goal to a new activation", () =>
    Effect.gen(function* () {
      const goal = yield* Ref.make<GoalRecord | undefined>(
        goalRecord("2", "Ship the slice."),
      );
      const first = yield* runTurns({ goal, steps: [Effect.void] });
      const second = yield* runTurns({ goal, steps: [Effect.void] });
      expect(second.messages).toEqual(first.messages);
      expect(second.messages[0]).toBe(
        `${block("2", "Ship the slice.")}\n\nreview the diff`,
      );
    }),
  );
});
