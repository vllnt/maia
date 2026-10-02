import { it as effectIt } from "@effect/vitest";
import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  type ConversationPromptRun,
  makeConversationRuntimeService,
  type SessionConversation,
} from "./scheduler.js";

const turn = {
  createdAt: "2026-01-01T00:00:00.000Z",
  id: "turn_executor",
  input: { text: "review the diff" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_executor",
  sessionRevision: "1",
  state: "dispatching",
  updatedAt: "2026-01-01T00:00:00.000Z",
} as unknown as Turn;

type Harness = {
  readonly callbacks: string[];
  readonly done: Deferred.Deferred<true>;
};

const activation = (
  harness: Harness,
  finishOn: string,
): ExecutorSessionActivationInput => {
  let claimed = false;
  const record = (entry: string) =>
    Effect.sync(() => harness.callbacks.push(entry)).pipe(
      Effect.andThen(
        entry.startsWith(finishOn)
          ? Deferred.succeed(harness.done, true)
          : Effect.void,
      ),
      Effect.asVoid,
    );
  return {
    activationAttemptId: "launching:attempt_executor",
    commandId: "command_executor",
    executor: { connectionId: "connection_01", kind: "codex-cli" },
    nodePrivateRoot: "/private/maia",
    onFailed: (reason) => record(`activation.failed:${reason}`),
    onStarted: (binding) =>
      record(`activation.started:${binding.runtimeThreadId}`),
    request: { kind: "start" },
    sessionId: "session_executor",
    turns: {
      beforeDispatch: () => Effect.void,
      claimNext: () =>
        Effect.sync(() => {
          if (claimed) return;
          claimed = true;
          return turn;
        }),
      onCompleted: ({ responseText }) =>
        record(`turn.completed:${responseText}`),
      onFailed: ({ reason, state }) => record(`turn.failed:${reason}:${state}`),
      onInterrupted: () => record("turn.interrupted"),
      onStarted: ({ runtimeTurnId }) => record(`turn.started:${runtimeTurnId}`),
    },
    workingDirectory: "/repositories/executor",
    workspaceId: "workspace_executor",
  };
};

const conversation = (
  prompt: SessionConversation["prompt"],
): SessionConversation => ({
  binding: { runtimeSessionId: "thread_01", runtimeThreadId: "thread_01" },
  failure: Effect.never,
  prompt,
});

const service = (
  open: () => Effect.Effect<SessionConversation, never, Scope.Scope>,
) =>
  makeConversationRuntimeService<ExecutorSessionActivationInput>(
    {
      executableVersion: "0.153.4",
      openConversation: open,
      runtimeName: "test_executor",
    },
    { requestIdFor: (turnId) => `executor.${turnId}` },
  );

const harness = Effect.gen(function* () {
  return { callbacks: [], done: yield* Deferred.make<true>() };
});

describe("shared Session conversation scheduler", () => {
  it("opens once, binds the runtime thread and settles a turn with text", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.succeed({
                    responseText: `done: ${input.message}`,
                  }),
                }),
              ),
            ),
          );
          yield* runtime.activateSession(activation(state, "turn.completed"));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(result).toEqual([
      "activation.started:thread_01",
      "turn.started:executor.turn_executor",
      "turn.completed:done: review the diff",
    ]);
  });

  it("fails a turn that settles without assistant text", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "" }),
                }),
              ),
            ),
          );
          yield* runtime.activateSession(activation(state, "turn.failed"));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(result).toContain("turn.failed:protocol_invalid:outcome-unknown");
  });

  it.each([
    ["saturated", "turn.failed:runtime_failed:failed"],
    ["command_not_implemented", "turn.failed:turn_rejected:failed"],
    ["deadline_exceeded", "turn.failed:turn_deadline_exceeded:outcome-unknown"],
    ["transport_failed", "turn.failed:runtime_exited:outcome-unknown"],
  ] as const)(
    "records a %s settlement with a state the turn ledger accepts",
    async (code, expected) => {
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const state = yield* harness;
            const runtime = yield* service(() =>
              Effect.succeed(
                conversation((input) =>
                  Effect.succeed({
                    requestId: input.requestId,
                    settled: Effect.fail(
                      makeNodeRuntimeError(code, "The runtime refused."),
                    ),
                  }),
                ),
              ),
            );
            yield* runtime.activateSession(activation(state, "turn.failed"));
            yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
            return state.callbacks;
          }),
        ),
      );
      expect(result).toContain(expected);
    },
  );

  it("reports an activation that cannot open as failed", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: () =>
                  Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "The executor could not start.",
                    ),
                  ),
                runtimeName: "test_executor",
              },
              { requestIdFor: (turnId) => `executor.${turnId}` },
            );
          yield* runtime.activateSession(
            activation(state, "activation.failed"),
          );
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(result).toEqual(["activation.failed:activation_failed"]);
  });

  it("stops the turn worker when its conversation fails while the worker starts", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state: Harness = yield* harness;
          const fatal = yield* Deferred.make<never, NodeRuntimeError>();
          const failFirstPrompt = Effect.sync(() => {
            Deferred.doneUnsafe(
              fatal,
              Effect.fail(
                makeNodeRuntimeError("transport_failed", "The runtime exited."),
              ),
            );
          });
          const runtime = yield* service(() =>
            Effect.succeed({
              ...conversation(() =>
                failFirstPrompt.pipe(
                  Effect.andThen(Effect.never),
                  Effect.onInterrupt(() =>
                    Effect.sync(() =>
                      state.callbacks.push("prompt.interrupted"),
                    ),
                  ),
                ),
              ),
              failure: Deferred.await(fatal),
            }),
          );
          yield* runtime.activateSession(
            activation(state, "activation.failed"),
          );
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(result).toEqual([
      "activation.started:thread_01",
      "prompt.interrupted",
      "activation.failed:runtime_exited",
    ]);
  });

  it("stops a live Session by ending its conversation scope", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const closed: string[] = [];
          const runtime = yield* service(() =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => closed.push("conversation closed")),
              );
              return conversation(() => Effect.never);
            }),
          );
          yield* runtime.activateSession(
            activation(state, "activation.started"),
          );
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          const before = yield* runtime.observeSessions;
          yield* runtime.stopSession("session_executor");
          yield* runtime.stopSession("session_unknown");
          return { after: yield* runtime.observeSessions, before, closed };
        }),
      ),
    );
    expect(result.before.map((item) => item.sessionId)).toEqual([
      "session_executor",
    ]);
    expect(result.after).toEqual([]);
    expect(result.closed).toEqual(["conversation closed"]);
  });

  it("gives back the Session slot after its conversation scope closes", async () => {
    const order = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const events: string[] = [];
          const admission = yield* makeSessionRuntimeAdmission({
            afterRelease: (sessionId) =>
              Effect.sync(() => events.push(`slot released:${sessionId}`)),
          });
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: () =>
                  Effect.gen(function* () {
                    yield* Effect.addFinalizer(() =>
                      Effect.sync(() => events.push("conversation closed")),
                    );
                    return conversation(() => Effect.never);
                  }),
                runtimeName: "test_executor",
              },
              { admission, requestIdFor: (turnId) => `executor.${turnId}` },
            );
          yield* runtime.activateSession(
            activation(state, "activation.started"),
          );
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          yield* runtime.stopSession("session_executor");
          return events;
        }),
      ),
    );
    expect(order).toEqual([
      "conversation closed",
      "slot released:session_executor",
    ]);
  });

  effectIt.effect(
    "answers false when a runtime outlives the stop deadline, then true",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const release = yield* Deferred.make<true>();
          const runtime = yield* service(() =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() => Deferred.await(release));
              return conversation(() => Effect.never);
            }),
          );
          yield* runtime.activateSession(
            activation(state, "activation.started"),
          );
          yield* Deferred.await(state.done);
          const stopping = yield* Effect.forkChild(
            runtime.stopSession("session_executor"),
          );
          yield* TestClock.adjust("3 seconds");
          const ended = yield* Fiber.join(stopping);
          yield* Deferred.succeed(release, true);
          const after = yield* runtime.stopSession("session_executor");
          expect({ after, ended }).toEqual({ after: true, ended: false });
        }),
      ),
  );

  it("sends the runtime interrupt before waiting for settlement", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const settled = yield* Deferred.make<string>();
          const interrupted: string[] = [];
          const run = (requestId: string): ConversationPromptRun => ({
            interrupt: Effect.sync(() => interrupted.push(requestId)).pipe(
              Effect.andThen(Deferred.succeed(settled, "")),
              Effect.asVoid,
            ),
            requestId,
            settled: Deferred.await(settled).pipe(
              Effect.map((responseText) => ({ responseText })),
            ),
          });
          const runtime = yield* service(() =>
            Effect.succeed({
              ...conversation((input) => Effect.succeed(run(input.requestId))),
              observe: Effect.succeed({
                activity: { declinedRequests: 0, eventCount: 4 },
              }),
            }),
          );
          yield* runtime.activateSession(activation(state, "turn.started"));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          const observedDuringTurn = yield* runtime.observeSessions;
          const acknowledged = yield* runtime.interruptRunningTurn({
            runtimeTurnId: "executor.turn_executor",
            sessionId: "session_executor",
          });
          const unknown = yield* Effect.flip(
            runtime.interruptRunningTurn({
              runtimeTurnId: "executor.turn_other",
              sessionId: "session_executor",
            }),
          );
          return {
            acknowledged,
            callbacks: state.callbacks,
            interrupted,
            observedAfterInterrupt: yield* runtime.observeSessions,
            observedDuringTurn,
            unknown,
          };
        }),
      ),
    );
    expect(result.acknowledged).toEqual({ acknowledged: true });
    expect(result.observedDuringTurn).toMatchObject([
      {
        observation: { activity: { eventCount: 4 } },
        runtimeThreadId: "thread_01",
        sessionId: "session_executor",
        turn: {
          runtimeTurnId: "executor.turn_executor",
          turnId: "turn_executor",
        },
      },
    ]);
    expect(result.observedAfterInterrupt[0]?.turn).toBeUndefined();
    expect(result.interrupted).toEqual(["executor.turn_executor"]);
    expect(result.callbacks).toContain("turn.interrupted");
    expect(result.callbacks).not.toContainEqual(
      expect.stringMatching(
        /^(?:activation\.failed|turn\.completed|turn\.failed)/u,
      ),
    );
    expect(result.unknown.code).toBe("resource_not_found");
  });
});
