import { it as effectIt } from "@effect/vitest";
import type { SessionStreamRecord, Turn } from "@maiaos/protocol";
import { Clock, Deferred, Effect, Fiber, Logger, Semaphore } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import {
  makeNodeRuntimeError,
  makeProcessExitError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { processResourcePolicy } from "../../runtime/process/resource/contract/index.js";
import { makeSessionRuntimeAdmission } from "../../session/runtime/index.js";
import {
  makeSessionStreamDatabaseOperations,
  makeSessionStreamHub,
} from "../../session/stream/index.js";
import { makeSessionTestDatabase } from "../../testing/database/index.js";

import type { ExecutorSessionActivationInput } from "./executor.js";
import {
  type ConversationPromptRun,
  type ConversationSettlement,
  makeConversationRuntimeService,
} from "./scheduler.js";
import {
  activation,
  conversation,
  type Harness,
  harness,
  service,
  turn,
} from "./testing/scheduler-fixture.js";

/** Records the stream's turn reports beside the ledger callbacks, in order. */
const recordingStreams = (state: Harness) => ({
  openIngest: () =>
    Effect.succeed({
      items: {
        itemCompleted: ({ key }: { readonly key: string }) => {
          state.callbacks.push(`stream.item.completed:${key}`);
        },
        itemDelta: ({ key }: { readonly key: string }) => {
          state.callbacks.push(`stream.item.delta:${key}`);
        },
        itemStarted: ({ key }: { readonly key: string }) => {
          state.callbacks.push(`stream.item.started:${key}`);
        },
      },
      turnCompleted: (status: string) => {
        state.callbacks.push(`stream.turn.${status}`);
        Deferred.doneUnsafe(state.done, Effect.succeed(true));
      },
      turnStarted: (turnId: string) => {
        state.callbacks.push(`stream.turn.started:${turnId}`);
      },
      turnSuspended: () => {
        state.callbacks.push("stream.turn.suspended");
      },
    }),
});

/** The turn callbacks when the first turn completes before or after the Node's stop. */
const turnsAfterFirstCompletes = (stopFirst: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state = yield* harness;
      const first = yield* Deferred.make<ConversationSettlement>();
      const stopRequested = yield* Deferred.make<true>();
      const second = { ...turn, id: "turn_second" } as Turn;
      const admission = yield* makeSessionRuntimeAdmission({
        stopping: Deferred.isDone(stopRequested),
      });
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: () =>
              Effect.succeed(
                conversation((input) =>
                  Effect.succeed({
                    requestId: input.requestId,
                    settled:
                      input.turnId === turn.id
                        ? Deferred.await(first)
                        : Effect.never,
                  }),
                ),
              ),
            runtimeName: "test_executor",
          },
          { admission, requestIdFor: (turnId) => `executor.${turnId}` },
        );
      yield* runtime.activateSession(
        activation(state, "turn.started", [turn, second]),
      );
      yield* Deferred.await(state.done);
      // The first turn is in flight when the stop begins and completes while
      // another runtime's teardown still runs.
      if (stopFirst) yield* Deferred.succeed(stopRequested, true);
      yield* Deferred.succeed(first, { responseText: "first" });
      yield* TestClock.adjust("1 second");
      return state.callbacks.filter((entry: string) =>
        entry.startsWith("turn."),
      );
    }),
  );

type Activator = {
  readonly activateSession: (
    input: ExecutorSessionActivationInput,
  ) => Effect.Effect<void, NodeRuntimeError>;
};

/** Stands in for the Session layer: activates again with the next try. */
const withOwner = (
  runtime: Activator,
  input: ExecutorSessionActivationInput,
  trace: string[] = [],
): ExecutorSessionActivationInput => ({
  ...input,
  onUnavailable: (attempt) =>
    Effect.sync(() => trace.push(`unavailable:${String(attempt)}`)).pipe(
      Effect.andThen(
        runtime.activateSession(
          withOwner(
            runtime,
            {
              ...input,
              request: {
                attempt,
                kind: "resume",
                runtimeSessionId: "thread_01",
                runtimeThreadId: "thread_01",
              },
            },
            trace,
          ),
        ),
      ),
    ),
});

type OpenScenario = {
  readonly error?: NodeRuntimeError;
  /** Tries that end before the Session starts. */
  readonly exits: number;
  readonly kind: "resume" | "start";
  /** False leaves no owner for the next try. */
  readonly owned?: boolean;
  /** Admissions that capacity refuses first. */
  readonly refusals?: number;
};

/** Capacity that refuses the first `refusals` admissions. */
const refusingAdmission = Effect.fn("refusingAdmission")(function* (
  refusals: number,
) {
  const inner = yield* makeSessionRuntimeAdmission();
  let seen = 0;
  return {
    ...inner,
    admit: (sessionId: string) =>
      Effect.suspend(() => {
        seen += 1;
        return seen <= refusals
          ? Effect.fail(
              makeNodeRuntimeError("saturated", "Capacity is exhausted.", true),
            )
          : inner.admit(sessionId);
      }),
  };
});

/** What a Session records, and each runtime open and close, when the first `exits` tries fail. */
const opensWith = ({
  error = processExitAtOpen,
  exits,
  kind,
  owned = true,
  refusals = 0,
}: OpenScenario) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state = yield* harness;
      const trace: string[] = [];
      const runtime = yield* service(
        () =>
          Effect.gen(function* () {
            const attempt = trace.filter((entry) =>
              entry.startsWith("open"),
            ).length;
            trace.push(`open:${String(attempt + 1)}`);
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => trace.push(`closed:${String(attempt + 1)}`)),
            );
            return yield* attempt < exits
              ? Effect.fail(error)
              : Effect.succeed(conversation(() => Effect.never));
          }),
        { admission: yield* refusingAdmission(refusals) },
      );
      const input: ExecutorSessionActivationInput = {
        ...activation(state, "never", []),
        request:
          kind === "resume"
            ? {
                kind,
                runtimeSessionId: "thread_01",
                runtimeThreadId: "thread_01",
              }
            : { kind },
      };
      yield* runtime.activateSession(
        owned ? withOwner(runtime, input, trace) : input,
      );
      yield* Effect.forEach(Array.from({ length: 8 }), () =>
        Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
      );
      return { callbacks: state.callbacks, trace };
    }),
  );

const processExitAtOpen = makeProcessExitError(
  "The Codex app-server process is unavailable.",
);

/** How a started Session records its recovery: not at all, or with a failing write. */
type RecoveryRecord = "absent" | "fails" | "records";

/** What a started Session records when its process ends after the start. */
const endsAfterStart = (recovery: RecoveryRecord) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state: Harness = yield* harness;
      const requests: string[] = [];
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: ({ activation: opened }) =>
              Effect.sync(() => {
                requests.push(opened.request.kind);
                return {
                  ...conversation(() => Effect.never),
                  failure:
                    requests.length === 1
                      ? Effect.fail(processExitAtOpen)
                      : Effect.never,
                };
              }),
            runtimeName: "test_executor",
          },
          { requestIdFor: (turnId) => `executor.${turnId}` },
        );
      const base = activation(state, "never", []);
      const recorded = Effect.sync(() => {
        state.callbacks.push("activation.recovering");
        return [];
      });
      yield* runtime.activateSession(
        recovery === "absent"
          ? base
          : withOwner(runtime, {
              ...base,
              onRecovering:
                recovery === "records"
                  ? recorded
                  : Effect.fail(
                      makeNodeRuntimeError("storage_failed", "Not written."),
                    ),
            }),
      );
      yield* Effect.forEach(Array.from({ length: 4 }), () =>
        Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
      );
      return { callbacks: state.callbacks, requests };
    }),
  );

/** The tries after the Node's stop began during the wait for the next try. */
const stopsDuringWait = Effect.scoped(
  Effect.gen(function* () {
    const state = yield* harness;
    const stopRequested = yield* Deferred.make<true>();
    const opens: string[] = [];
    const admission = yield* makeSessionRuntimeAdmission({
      stopping: Deferred.isDone(stopRequested),
    });
    const runtime = yield* service(
      () =>
        Effect.sync(() => opens.push("open")).pipe(
          Effect.andThen(Effect.fail(processExitAtOpen)),
        ),
      { admission },
    );
    yield* runtime.activateSession(
      withOwner(runtime, {
        ...activation(state, "never", []),
        request: {
          kind: "resume",
          runtimeSessionId: "thread_01",
          runtimeThreadId: "thread_01",
        },
      }),
    );
    yield* Effect.yieldNow;
    yield* Deferred.succeed(stopRequested, true);
    yield* Effect.forEach(Array.from({ length: 4 }), () =>
      Effect.yieldNow.pipe(Effect.andThen(TestClock.adjust("2 seconds"))),
    );
    return { callbacks: state.callbacks, opens };
  }),
);

/** When each try opens, with a resume by hand during the first wait. */
const resumedDuringWait = Effect.scoped(
  Effect.gen(function* () {
    const state = yield* harness;
    const opens: number[] = [];
    const runtime = yield* service(() =>
      Clock.currentTimeMillis.pipe(
        Effect.tap((at) => Effect.sync(() => opens.push(at))),
        Effect.andThen(Effect.fail(processExitAtOpen)),
      ),
    );
    const input: ExecutorSessionActivationInput = {
      ...activation(state, "never", []),
      request: {
        kind: "resume",
        runtimeSessionId: "thread_01",
        runtimeThreadId: "thread_01",
      },
    };
    const settle = Effect.forEach(
      Array.from({ length: 3 }),
      () => Effect.yieldNow,
    );
    yield* runtime.activateSession(withOwner(runtime, input));
    yield* settle;
    yield* TestClock.adjust("1 second");
    yield* runtime.activateSession(withOwner(runtime, input));
    yield* settle;
    yield* TestClock.adjust("1 second");
    yield* settle;
    const whenFirstWaitEnds = [...opens];
    yield* TestClock.adjust("1 second");
    yield* settle;
    return { opens, whenFirstWaitEnds };
  }),
);

/** The turn callbacks when a runtime ends after the Node's stop began. */
const endsWhileStopping = (promptFirst: boolean) =>
  Effect.scoped(
    Effect.gen(function* () {
      const state = yield* harness;
      const exit = yield* Deferred.make<never, NodeRuntimeError>();
      const settled = yield* Deferred.make<
        ConversationSettlement,
        NodeRuntimeError
      >();
      const stopRequested = yield* Deferred.make<true>();
      const admission = yield* makeSessionRuntimeAdmission({
        stopping: Deferred.isDone(stopRequested),
      });
      const ended = makeProcessExitError(
        "The Codex app-server process is unavailable (exit code 0).",
      );
      const runtime =
        yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
          {
            executableVersion: "0.153.4",
            openConversation: () =>
              Effect.succeed({
                ...conversation((input) =>
                  Effect.succeed({
                    requestId: input.requestId,
                    settled: Deferred.await(settled),
                  }),
                ),
                failure: Deferred.await(exit),
              }),
            runtimeName: "test_executor",
          },
          {
            admission,
            requestIdFor: (turnId) => `executor.${turnId}`,
            streams: recordingStreams(state),
          },
        );
      yield* runtime.activateSession(activation(state, "turn.started"));
      yield* Deferred.await(state.done);
      yield* Deferred.succeed(stopRequested, true);
      const endTurn = Deferred.fail(settled, ended);
      const endRuntime = Deferred.fail(exit, ended);
      yield* promptFirst ? endTurn : endRuntime;
      yield* TestClock.adjust("1 second");
      yield* promptFirst ? endRuntime : endTurn;
      yield* TestClock.adjust("1 second");
      return state.callbacks.filter(
        (entry: string) =>
          entry.startsWith("activation.failed") ||
          entry.startsWith("stream.turn.") ||
          entry.startsWith("turn."),
      );
    }),
  );

describe("shared Session conversation scheduler", () => {
  it("opens no runtime for a launch the Session no longer wants", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const asked = yield* Deferred.make<true>();
          let opened = 0;
          const runtime = yield* service(() => {
            opened += 1;
            return Effect.succeed(conversation(() => Effect.never));
          });
          yield* runtime.activateSession({
            ...activation(state, "never"),
            stillWanted: Deferred.succeed(asked, true).pipe(Effect.as(false)),
          });
          yield* Deferred.await(asked);
          yield* Effect.sleep("20 millis");
          return { callbacks: state.callbacks, opened };
        }),
      ),
    );
    expect(result).toEqual({ callbacks: [], opened: 0 });
  });

  it("lets a stop interrupt a launch that waits on its check, so the runtime never opens", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const asking = yield* Deferred.make<true>();
          let opened = 0;
          const runtime = yield* service(() => {
            opened += 1;
            return Effect.succeed(conversation(() => Effect.never));
          });
          yield* runtime.activateSession({
            ...activation(state, "never"),
            stillWanted: Deferred.succeed(asking, true).pipe(
              Effect.andThen(Effect.never),
            ),
          });
          yield* Deferred.await(asking);
          const ended = yield* runtime.stopSession("session_executor");
          return { callbacks: state.callbacks, ended, opened };
        }),
      ),
    );
    expect(result).toEqual({ callbacks: [], ended: true, opened: 0 });
  });

  it("frees the Session when a stop ends it before the first try", async () => {
    const callbacks = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const inner = yield* makeSessionRuntimeAdmission();
          let checks = 0;
          const stopping = Effect.suspend(() => {
            checks += 1;
            return checks === 1 ? Effect.never : inner.stopping;
          });
          const runtime = yield* service(
            () => Effect.succeed(conversation(() => Effect.never)),
            { admission: { ...inner, stopping } },
          );
          yield* runtime.activateSession(activation(state, "never"));
          yield* runtime.stopSession("session_executor");
          yield* runtime.activateSession(activation(state, "never"));
          yield* Effect.sleep("20 millis");
          return state.callbacks;
        }),
      ),
    );
    expect(callbacks).toEqual(["activation.started:thread_01"]);
  });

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

  it("records the tokens and model calls a settlement reports with the turn", async () => {
    const tokenUsage = {
      cachedInputTokens: 4,
      inputTokens: 14,
      modelCallCount: 2,
      outputTokens: 3,
      reasoningOutputTokens: 0,
      totalTokens: 17,
    };
    const completed: unknown[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const base = activation(state, "turn.completed");
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "done", tokenUsage }),
                }),
              ),
            ),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onCompleted: (input) =>
                Effect.sync(() => completed.push(input)).pipe(
                  Effect.andThen(base.turns.onCompleted(input)),
                ),
            },
          });
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
        }),
      ),
    );
    expect(completed).toEqual([
      { responseText: "done", tokenUsage, turnId: "turn_executor" },
    ]);
  });

  it("forwards the items of a turn with no text, completes it and logs one content-free warning", async () => {
    const tool = { kind: "tool_call", name: "Read" } as const;
    const logs: unknown[] = [];
    const logger = Logger.make(({ message }) => {
      logs.push(message);
    });
    const callbacks = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: ({ items }) =>
                  Effect.succeed(
                    conversation((input) =>
                      Effect.sync(() => {
                        items?.itemStarted({ item: tool, key: "tool_1" });
                        items?.itemCompleted({
                          item: tool,
                          key: "tool_1",
                          status: "completed",
                        });
                      }).pipe(
                        Effect.as({
                          requestId: input.requestId,
                          settled: Effect.succeed({ responseText: "" }),
                        }),
                      ),
                    ),
                  ),
                runtimeName: "test_executor",
              },
              {
                requestIdFor: (turnId) => `executor.${turnId}`,
                streams: recordingStreams(state),
              },
            );
          yield* runtime.activateSession(activation(state, "stream.turn."));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ).pipe(Effect.provide(Logger.layer([logger]))),
    );
    expect(callbacks.slice(-5)).toEqual([
      "stream.item.started:tool_1",
      "stream.item.completed:tool_1",
      "turn.started:executor.turn_executor",
      "turn.completed:",
      "stream.turn.completed",
    ]);
    expect(logs).toEqual([
      [
        "maia.node.test_executor_turn_completed_without_text",
        new Map<string, unknown>([
          ["sessionId", "session_executor"],
          ["turnId", "turn_executor"],
        ]),
      ],
    ]);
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

  it("records why a runtime failed a turn and why an activation failed", async () => {
    const failures: unknown[] = [];
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const base = activation(state, "turn.failed");
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.fail(
                    new NodeRuntimeError({
                      code: "authentication_failed",
                      failure: {
                        code: "authentication_failed",
                        message: "The model provider rejected the credentials.",
                      },
                      message: "The Codex turn failed.",
                      retryable: false,
                    }),
                  ),
                }),
              ),
            ),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onFailed: (input) =>
                Effect.sync(() => failures.push(input)).pipe(
                  Effect.andThen(base.turns.onFailed(input)),
                ),
            },
          });
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          const opened = yield* Effect.result(
            Effect.scoped(
              Effect.gen(function* () {
                const failing =
                  yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
                    {
                      executableVersion: "0.153.4",
                      openConversation: () =>
                        Effect.fail(
                          makeNodeRuntimeError(
                            "command_not_implemented",
                            "Codex is not authorized on this node.",
                          ),
                        ),
                      runtimeName: "test_executor",
                    },
                    { requestIdFor: (turnId) => `executor.${turnId}` },
                  );
                const done = yield* Deferred.make<unknown>();
                yield* failing.activateSession({
                  ...activation(yield* harness, "never"),
                  onFailed: (reason, failure) =>
                    Deferred.succeed(done, { failure, reason }).pipe(
                      Effect.asVoid,
                    ),
                });
                return yield* Deferred.await(done).pipe(
                  Effect.timeout("2 seconds"),
                );
              }),
            ),
          );
          return { opened, state: state.callbacks };
        }),
      ),
    );
    expect(failures).toEqual([
      {
        failure: {
          code: "authentication_failed",
          message: "The model provider rejected the credentials.",
        },
        reason: "runtime_failed",
        state: "failed",
        turnId: "turn_executor",
      },
    ]);
    expect(result.opened).toMatchObject({
      _tag: "Success",
      success: {
        failure: {
          code: "command_not_implemented",
          message: "Codex is not authorized on this node.",
        },
        reason: "activation_failed",
      },
    });
  });

  it.each([
    { endings: [], kind: "processExit", stopFirst: true },
    {
      endings: [
        "turn.failed:runtime_exited:outcome-unknown",
        "activation.failed:runtime_exited",
      ],
      kind: "processExit",
      stopFirst: false,
    },
    {
      endings: [
        "turn.failed:runtime_exited:outcome-unknown",
        "activation.failed:runtime_exited",
      ],
      kind: "vendorRefusal",
      stopFirst: true,
    },
    {
      endings: [
        "turn.failed:runtime_exited:outcome-unknown",
        "activation.failed:runtime_exited",
      ],
      kind: "configurationFailure",
      stopFirst: true,
    },
  ] as const)(
    "a $kind mid-turn ends its Session only when the Node's stop did not cause it (stop first: $stopFirst)",
    async ({ endings, kind, stopFirst }) => {
      const failure = {
        configurationFailure: makeNodeRuntimeError(
          "configuration_invalid",
          "The Codex configuration is invalid.",
        ),
        processExit: makeProcessExitError(
          "The Codex app-server process is unavailable (exit code 0).",
        ),
        // The Codex adapter reports policy refusals and vendor errors as transport failures.
        vendorRefusal: makeNodeRuntimeError(
          "transport_failed",
          "The Codex turn ended as interrupted.",
        ),
      }[kind];
      const result = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const state = yield* harness;
            const exit = yield* Deferred.make<never, NodeRuntimeError>();
            const stopRequested = yield* Deferred.make<true>();
            const released = yield* Deferred.make<true>();
            const admission = yield* makeSessionRuntimeAdmission({
              afterRelease: () => Deferred.succeed(released, true),
              stopping: Deferred.isDone(stopRequested),
            });
            const runtime =
              yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
                {
                  executableVersion: "0.153.4",
                  openConversation: () =>
                    Effect.succeed({
                      ...conversation((input) =>
                        Effect.succeed({
                          requestId: input.requestId,
                          settled: Effect.never,
                        }),
                      ),
                      failure: Deferred.await(exit),
                    }),
                  runtimeName: "test_executor",
                },
                { admission, requestIdFor: (turnId) => `executor.${turnId}` },
              );
            yield* runtime.activateSession(activation(state, "turn.started"));
            yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
            // The Node's stop begins, then its worker exits as the stop signal reaches it.
            if (stopFirst) yield* Deferred.succeed(stopRequested, true);
            yield* Deferred.fail(exit, failure);
            // Releasing the slot is the last step of the activation's end.
            yield* Deferred.await(released).pipe(Effect.timeout("2 seconds"));
            return state.callbacks.filter(
              (entry: string) =>
                entry.startsWith("activation.failed") ||
                entry.startsWith("turn."),
            );
          }),
        ),
      );
      expect(result).toEqual([
        "turn.started:executor.turn_executor",
        ...endings,
      ]);
    },
  );

  effectIt.effect("claims the next queued turn while the Node runs", () =>
    turnsAfterFirstCompletes(false).pipe(
      Effect.map((callbacks) => {
        expect(callbacks).toEqual([
          "turn.started:executor.turn_executor",
          "turn.completed:first",
          "turn.started:executor.turn_second",
        ]);
      }),
    ),
  );

  effectIt.effect(
    "resumes a Session again, after its failed attempt closed, when its runtime process ends first",
    () =>
      opensWith({ exits: 2, kind: "resume" }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(trace).toEqual([
            "open:1",
            "closed:1",
            "unavailable:2",
            "open:2",
            "closed:2",
            "unavailable:3",
            "open:3",
            "closed:3",
          ]);
          expect(callbacks).toEqual(["activation.started:thread_01"]);
        }),
      ),
  );

  effectIt.effect(
    "leaves the Session recovering, not failed, when every try of its resume ends",
    () =>
      opensWith({ exits: 99, kind: "resume" }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(
            trace.filter((entry) => entry.startsWith("open")),
          ).toHaveLength(4);
          expect(trace.at(-1)).toBe("closed:4");
          expect(trace).not.toContain("unavailable:5");
          expect(callbacks).toEqual(["activation.exhausted:transport_failed"]);
        }),
      ),
  );

  effectIt.effect(
    "logs why each try of a resume failed, by code and fixed message, and records the last code",
    () => {
      const logs: unknown[] = [];
      const logger = Logger.make(({ message }) => {
        logs.push(message);
      });
      return opensWith({
        error: makeNodeRuntimeError(
          "frame_too_large",
          "The Codex output exceeded its bound.",
        ),
        exits: 99,
        kind: "resume",
      }).pipe(
        Effect.provide(Logger.layer([logger])),
        Effect.map(({ callbacks }) => {
          const unavailable = logs.filter(
            (entry) =>
              Array.isArray(entry) &&
              entry[0] === "maia.node.test_executor_activation_unavailable",
          );
          expect(unavailable).toHaveLength(4);
          expect(unavailable.at(-1)).toEqual([
            "maia.node.test_executor_activation_unavailable",
            new Map<string, unknown>([
              ["attempt", 4],
              ["attempts", 4],
              ["code", "frame_too_large"],
              ["exhausted", true],
              ["message", "The Codex output exceeded its bound."],
              ["remedy", "maia session resume session_executor"],
              ["sessionId", "session_executor"],
            ]),
          ]);
          expect(callbacks).toEqual(["activation.exhausted:frame_too_large"]);
        }),
      );
    },
  );

  effectIt.effect(
    "resumes a started Session on its bound thread when its process ends, and keeps it from failing",
    () =>
      endsAfterStart("records").pipe(
        Effect.map(({ callbacks, requests }) => {
          expect(requests).toEqual(["start", "resume"]);
          expect(callbacks).toEqual([
            "activation.started:thread_01",
            "activation.recovering",
            "activation.started:thread_01",
          ]);
        }),
      ),
  );

  effectIt.effect(
    "fails a started Session whose process ends when its activation cannot record the recovery",
    () =>
      endsAfterStart("absent").pipe(
        Effect.map(({ callbacks, requests }) => {
          expect(requests).toEqual(["start"]);
          expect(callbacks).toEqual([
            "activation.started:thread_01",
            "activation.failed:runtime_exited",
          ]);
        }),
      ),
  );

  effectIt.effect("starts no try after the Node began to stop", () =>
    stopsDuringWait.pipe(
      Effect.map(({ callbacks, opens }) => {
        expect(opens).toEqual(["open"]);
        expect(callbacks).toEqual([]);
      }),
    ),
  );

  effectIt.effect(
    "ignores the wait of an older activation when a resume by hand started a newer one",
    () =>
      resumedDuringWait.pipe(
        Effect.map(({ opens, whenFirstWaitEnds }) => {
          expect(whenFirstWaitEnds).toEqual([0, 1000]);
          expect(opens).toEqual([0, 1000, 3000]);
        }),
      ),
  );

  effectIt.effect(
    "resumes again after a transport failure that is not an exit",
    () =>
      opensWith({
        error: makeNodeRuntimeError(
          "transport_failed",
          "The transport failed.",
        ),
        exits: 1,
        kind: "resume",
      }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(trace).toEqual([
            "open:1",
            "closed:1",
            "unavailable:2",
            "open:2",
            "closed:2",
          ]);
          expect(callbacks).toEqual(["activation.started:thread_01"]);
        }),
      ),
  );

  effectIt.effect("tries a resume again after capacity refused it", () =>
    opensWith({ exits: 0, kind: "resume", refusals: 1 }).pipe(
      Effect.map(({ callbacks, trace }) => {
        expect(trace).toEqual(["unavailable:2", "open:1", "closed:1"]);
        expect(callbacks).toEqual(["activation.started:thread_01"]);
      }),
    ),
  );

  effectIt.effect("stops after four tries when capacity stays refused", () =>
    opensWith({ exits: 0, kind: "resume", refusals: 99 }).pipe(
      Effect.map(({ callbacks, trace }) => {
        expect(trace).toEqual([
          "unavailable:2",
          "unavailable:3",
          "unavailable:4",
        ]);
        expect(callbacks).toEqual(["activation.exhausted:saturated"]);
      }),
    ),
  );

  effectIt.effect(
    "fails a resume whose activation has no owner to take the next try",
    () =>
      opensWith({ exits: 1, kind: "resume", owned: false }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(trace).toEqual(["open:1", "closed:1"]);
          expect(callbacks).toEqual(["activation.failed:activation_failed"]);
        }),
      ),
  );

  effectIt.effect(
    "does not try again, or fail the Session, when the recovery cannot be recorded",
    () =>
      endsAfterStart("fails").pipe(
        Effect.map(({ callbacks, requests }) => {
          expect(requests).toEqual(["start"]);
          expect(callbacks).toEqual(["activation.started:thread_01"]);
        }),
      ),
  );

  effectIt.effect(
    "fails a new thread's start at once, because its outcome may be unknown",
    () =>
      opensWith({ exits: 1, kind: "start" }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(trace).toEqual(["open:1", "closed:1"]);
          expect(callbacks).toEqual(["activation.failed:activation_failed"]);
        }),
      ),
  );

  effectIt.effect(
    "fails a resume at once after a failure that is not an exit",
    () =>
      opensWith({
        error: makeNodeRuntimeError(
          "command_not_implemented",
          "Not authorized.",
        ),
        exits: 1,
        kind: "resume",
      }).pipe(
        Effect.map(({ callbacks, trace }) => {
          expect(trace).toEqual(["open:1", "closed:1"]);
          expect(callbacks).toEqual(["activation.failed:activation_failed"]);
        }),
      ),
  );

  effectIt.effect(
    "leaves the next queued turn queued once the Node stops",
    () =>
      turnsAfterFirstCompletes(true).pipe(
        Effect.map((callbacks) => {
          expect(callbacks).toEqual([
            "turn.started:executor.turn_executor",
            "turn.completed:first",
          ]);
        }),
      ),
  );

  effectIt.effect.each([
    { order: "the prompt failure first", promptFirst: true },
    { order: "the runtime exit first", promptFirst: false },
  ])(
    "marks neither the turn nor the Session failed when a worker ends once the Node stops ($order)",
    ({ promptFirst }) =>
      endsWhileStopping(promptFirst).pipe(
        Effect.map((callbacks) => {
          // Neither the ledger nor the stream records the turn as ended.
          expect(callbacks).toEqual([
            "stream.turn.started:turn_executor",
            "turn.started:executor.turn_executor",
          ]);
        }),
      ),
  );

  effectIt.effect(
    "claims nothing when the Node begins to stop during the dispatch validation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const stopRequested = yield* Deferred.make<true>();
          const validated = yield* Deferred.make<true>();
          const claims: string[] = [];
          const admission = yield* makeSessionRuntimeAdmission({
            stopping: Deferred.isDone(stopRequested),
          });
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: () =>
                  Effect.succeed(
                    conversation((input) =>
                      Effect.succeed({
                        requestId: input.requestId,
                        settled: Effect.never,
                      }),
                    ),
                  ),
                runtimeName: "test_executor",
              },
              { admission, requestIdFor: (turnId) => `executor.${turnId}` },
            );
          const base = activation(state, "never");
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              beforeDispatch: () =>
                Deferred.succeed(stopRequested, true).pipe(
                  Effect.andThen(Deferred.succeed(validated, true)),
                  Effect.asVoid,
                ),
              claimNext: () =>
                Effect.sync(() => {
                  claims.push("claimed");
                  return turn;
                }),
            },
          });
          yield* Deferred.await(validated);
          yield* TestClock.adjust("1 second");
          expect(claims).toEqual([]);
        }),
      ),
  );

  it("keeps a turn whose runtime could not confirm it stopped outcome-unknown, with why", async () => {
    const failures: unknown[] = [];
    const failure = {
      code: "connection_failed",
      message: "Codex could not reach the model provider.",
    };
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const base = activation(state, "turn.failed");
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.fail(
                    new NodeRuntimeError({
                      code: "deadline_exceeded",
                      failure,
                      message: "Codex did not confirm it stopped the turn.",
                      retryable: false,
                    }),
                  ),
                }),
              ),
            ),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onFailed: (input) =>
                Effect.sync(() => failures.push(input)).pipe(
                  Effect.andThen(base.turns.onFailed(input)),
                ),
            },
          });
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
        }),
      ),
    );
    expect(failures).toEqual([
      {
        failure,
        reason: "turn_deadline_exceeded",
        state: "outcome-unknown",
        turnId: "turn_executor",
      },
    ]);
  });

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
          yield* TestClock.adjust(
            processResourcePolicy.sessionStopWaitMilliseconds,
          );
          const ended = yield* Fiber.join(stopping);
          yield* Deferred.succeed(release, true);
          const after = yield* runtime.stopSession("session_executor");
          expect({ after, ended }).toEqual({ after: true, ended: false });
        }),
      ),
  );

  effectIt.effect(
    "answers true when a runtime's helper proves its cleanup late in its own wait",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime = yield* service(() =>
            Effect.gen(function* () {
              // A helper whose clean proof comes at 2.95 s, after 100 ms of
              // earlier finalizers.
              yield* Effect.addFinalizer(() => Effect.sleep(3050));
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
          yield* TestClock.adjust(3050);
          expect(yield* Fiber.join(stopping)).toBe(true);
        }),
      ),
  );

  effectIt.effect(
    "leaves an activation running when its stop is no longer confirmed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const closed: string[] = [];
          const runtime = yield* service(() =>
            Effect.gen(function* () {
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => closed.push("closed")),
              );
              return conversation(() => Effect.never);
            }),
          );
          yield* runtime.activateSession(
            activation(state, "activation.started"),
          );
          yield* Deferred.await(state.done);
          const kept = yield* runtime.stopSession(
            "session_executor",
            Effect.succeed(false),
          );
          const keptClosed = [...closed];
          yield* runtime.stopSession("session_executor");
          expect({ closed, kept, keptClosed }).toEqual({
            closed: ["closed"],
            kept: true,
            keptClosed: [],
          });
        }),
      ),
  );

  effectIt.effect(
    "ends the activation it selected, not one scheduled while it confirms",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const first = yield* harness;
          const second = yield* harness;
          const closed: string[] = [];
          const opened: string[] = [];
          const runtime = yield* service(() =>
            Effect.gen(function* () {
              const label = `activation_${String(opened.length + 1)}`;
              opened.push(label);
              yield* Effect.addFinalizer(() =>
                Effect.sync(() => closed.push(label)),
              );
              return conversation(() => Effect.never);
            }),
          );
          yield* runtime.activateSession(
            activation(first, "activation.started"),
          );
          yield* Deferred.await(first.done);
          const replaced = runtime
            .stopSession("session_executor")
            .pipe(
              Effect.andThen(
                runtime.activateSession(
                  activation(second, "activation.started"),
                ),
              ),
              Effect.andThen(Deferred.await(second.done)),
              Effect.as(true),
            );
          yield* runtime.stopSession("session_executor", replaced);
          expect({ closed, opened }).toEqual({
            closed: ["activation_1"],
            opened: ["activation_1", "activation_2"],
          });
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

  it("keeps the next turn live when an interrupt settles the one before", async () => {
    const second = { ...turn, id: "turn_second" };
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const interrupted = yield* Deferred.make<string>();
          const secondStarted = yield* Deferred.make<true>();
          const run = (requestId: string): ConversationPromptRun =>
            requestId === "executor.turn_executor"
              ? {
                  interrupt: Deferred.succeed(interrupted, "").pipe(
                    Effect.asVoid,
                  ),
                  requestId,
                  settled: Deferred.await(interrupted).pipe(
                    Effect.map((responseText) => ({ responseText })),
                  ),
                }
              : { requestId, settled: Effect.never };
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                input.requestId === "executor.turn_second"
                  ? Deferred.succeed(secondStarted, true).pipe(
                      Effect.as(run(input.requestId)),
                    )
                  : Effect.succeed(run(input.requestId)),
              ),
            ),
          );
          yield* runtime.activateSession(
            activation(state, "turn.started:executor.turn_executor", [
              turn,
              second,
            ]),
          );
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          yield* runtime.interruptRunningTurn({
            runtimeTurnId: "executor.turn_executor",
            sessionId: "session_executor",
          });
          yield* Deferred.await(secondStarted).pipe(
            Effect.timeout("2 seconds"),
          );
          return yield* runtime.observeSessions;
        }),
      ),
    );
    expect(observed[0]?.turn).toMatchObject({
      runtimeTurnId: "executor.turn_second",
      turnId: "turn_second",
    });
  });

  it("does not interrupt a turn the worker is already settling", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const settling = yield* Deferred.make<true>();
          const gate = yield* Deferred.make<true>();
          const base = activation(state, "turn.completed");
          const runtime = yield* service(() =>
            Effect.succeed(
              conversation((input) =>
                Effect.succeed({
                  requestId: input.requestId,
                  settled: Effect.succeed({ responseText: "done" }),
                }),
              ),
            ),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onCompleted: (input) =>
                Deferred.succeed(settling, true).pipe(
                  Effect.andThen(Deferred.await(gate)),
                  Effect.andThen(base.turns.onCompleted(input)),
                ),
            },
          });
          yield* Deferred.await(settling).pipe(Effect.timeout("2 seconds"));
          const refused = yield* Effect.flip(
            runtime.interruptRunningTurn({
              runtimeTurnId: "executor.turn_executor",
              sessionId: "session_executor",
            }),
          );
          yield* Deferred.succeed(gate, true);
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return { callbacks: state.callbacks, refused };
        }),
      ),
    );
    expect(result.refused.code).toBe("resource_not_found");
    expect(result.callbacks).not.toContain("turn.interrupted");
    expect(result.callbacks).toContain("turn.completed:done");
  });

  it("fails the Session even when its live turn cannot be failed", async () => {
    const callbacks = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const crashed = yield* Deferred.make<true>();
          const base = activation(state, "activation.failed");
          const runtime = yield* service(() =>
            Effect.succeed({
              ...conversation((input) =>
                Deferred.succeed(crashed, true).pipe(
                  Effect.as({
                    requestId: input.requestId,
                    settled: Effect.never,
                  }),
                ),
              ),
              failure: Deferred.await(crashed).pipe(
                Effect.andThen(
                  Effect.fail(
                    makeNodeRuntimeError(
                      "transport_failed",
                      "The runtime exited.",
                    ),
                  ),
                ),
              ),
            }),
          );
          yield* runtime.activateSession({
            ...base,
            turns: {
              ...base.turns,
              onFailed: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "The turn moved on.",
                  ),
                ),
            },
          });
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(callbacks).toContain("activation.failed:runtime_exited");
  });

  it.each([
    {
      label: "an answer",
      recorded: "turn.completed:done",
      responseText: "done",
      status: "completed",
    },
    {
      label: "no text",
      recorded: "turn.completed:",
      responseText: "",
      status: "completed",
    },
  ] as const)(
    "streams a turn that settles with $label after the ledger records it",
    async ({ recorded, responseText, status }) => {
      const callbacks = await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const state = yield* harness;
            const runtime =
              yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
                {
                  executableVersion: "0.153.4",
                  openConversation: () =>
                    Effect.succeed(
                      conversation((input) =>
                        Effect.succeed({
                          requestId: input.requestId,
                          settled: Effect.succeed({ responseText }),
                        }),
                      ),
                    ),
                  runtimeName: "test_executor",
                },
                {
                  requestIdFor: (turnId) => `executor.${turnId}`,
                  streams: recordingStreams(state),
                },
              );
            yield* runtime.activateSession(activation(state, "stream.turn."));
            yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
            return state.callbacks;
          }),
        ),
      );
      expect(callbacks.slice(-2)).toEqual([recorded, `stream.turn.${status}`]);
    },
  );

  it("streams a turn whose answer the ledger refuses as failed", async () => {
    const callbacks = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: () =>
                  Effect.succeed(
                    conversation((input) =>
                      Effect.succeed({
                        requestId: input.requestId,
                        settled: Effect.succeed({ responseText: "done" }),
                      }),
                    ),
                  ),
                runtimeName: "test_executor",
              },
              {
                requestIdFor: (turnId) => `executor.${turnId}`,
                streams: recordingStreams(state),
              },
            );
          const input = activation(state, "stream.turn.");
          yield* runtime.activateSession({
            ...input,
            turns: {
              ...input.turns,
              onCompleted: () =>
                Effect.fail(
                  makeNodeRuntimeError("storage_conflict", "Already settled."),
                ),
            },
          });
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          return state.callbacks;
        }),
      ),
    );
    expect(callbacks).toContain("stream.turn.failed");
    expect(callbacks).not.toContain("stream.turn.completed");
  });

  it("streams an interrupted turn as the ledger records it, even when it settled with an answer", async () => {
    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const state = yield* harness;
          const answered = yield* Deferred.make<ConversationSettlement>();
          const hub = yield* makeSessionStreamHub({
            epoch: "instance_scheduler",
            store: makeSessionStreamDatabaseOperations(
              makeSessionTestDatabase(),
              yield* Semaphore.make(1),
            ),
          });
          const viewer = yield* hub.attach("session_executor");
          const runtime =
            yield* makeConversationRuntimeService<ExecutorSessionActivationInput>(
              {
                executableVersion: "0.153.4",
                openConversation: () =>
                  Effect.succeed(
                    conversation((input) =>
                      Effect.succeed({
                        interrupt: Deferred.succeed(answered, {
                          responseText: "finished first",
                        }).pipe(Effect.asVoid),
                        requestId: input.requestId,
                        settled: Deferred.await(answered),
                      }),
                    ),
                  ),
                runtimeName: "test_executor",
              },
              {
                requestIdFor: (turnId) => `executor.${turnId}`,
                streams: hub,
              },
            );
          yield* runtime.activateSession(activation(state, "turn.started"));
          yield* Deferred.await(state.done).pipe(Effect.timeout("2 seconds"));
          yield* runtime.interruptRunningTurn({
            runtimeTurnId: "executor.turn_executor",
            sessionId: "session_executor",
          });
          const taken: SessionStreamRecord[] = [];
          yield* viewer.take.pipe(
            Effect.tap((batch) => Effect.sync(() => taken.push(...batch))),
            Effect.repeat({
              until: () =>
                taken.some((record) => record.type === "turn.completed"),
            }),
            Effect.timeout("2 seconds"),
          );
          return { callbacks: state.callbacks, records: taken };
        }),
      ),
    );
    expect(outcome.records.at(-1)).toMatchObject({
      status: "interrupted",
      type: "turn.completed",
    });
    expect(outcome.callbacks).toContain("turn.interrupted");
  });
});
