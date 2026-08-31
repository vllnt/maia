import type { Turn } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors.js";

import { type PiRpcFailure, piRpcFailure } from "./contract.js";
import type { PiRpcConversation, PiRpcSettlement } from "./conversation.js";
import { makePiRpcSessionScheduler } from "./session-service.js";

const now = "2026-08-17T18:00:00.000Z";
const noTurn: Turn | undefined = undefined;

const turn = (id: string): Turn => ({
  createdAt: now,
  id,
  input: { text: "Conversation only.", type: "text" },
  revision: "1",
  schemaVersion: 1,
  sessionId: "session_pi_rpc_test",
  sessionRevision: "3",
  state: "dispatching",
  updatedAt: now,
});

const makeConversation = Effect.fn("PiRpcSessionTest.makeConversation")(
  function* () {
    const messageEnd = yield* Deferred.make<
      | {
          readonly message: {
            readonly content: string;
            readonly role: "assistant";
          };
          readonly state: "message_end";
        }
      | { readonly state: "not_emitted_before_settlement" }
    >();
    const settled = yield* Deferred.make<PiRpcSettlement>();
    const failure = yield* Deferred.make<never>();
    const promptAccepted = yield* Deferred.make<string>();
    const aborts = yield* Ref.make<readonly string[]>([]);
    const conversation: PiRpcConversation = {
      abort: ({ requestId }) =>
        Ref.update(aborts, (values) => [...values, requestId]).pipe(
          Effect.as({
            acknowledged: true as const,
            requestId,
            settlement: Deferred.await(settled),
          }),
        ),
      activation: {
        kind: "fresh",
        promptReplay: "never",
        sessionFile:
          "/private/maia/harness/pi-rpc/native-session/sessions/session.jsonl",
        sessionId: "native-session",
      },
      cleanup: Effect.never,
      failure: Deferred.await(failure),
      getState: Effect.never,
      processExit: Effect.never,
      prompt: ({ requestId }) =>
        Deferred.succeed(promptAccepted, requestId).pipe(
          Effect.as({
            acceptance: "accepted" as const,
            messageEnd: Deferred.await(messageEnd),
            requestId,
            settled: Deferred.await(settled),
          }),
        ),
    };
    return { aborts, conversation, messageEnd, promptAccepted, settled };
  },
);

const activation = (
  conversation: PiRpcConversation,
  state: {
    readonly completed: Deferred.Deferred<string>;
    readonly failed: Deferred.Deferred<{
      readonly reason: string;
      readonly state: string;
    }>;
    readonly interrupted: Deferred.Deferred<string>;
    readonly running: Deferred.Deferred<string>;
  },
) => {
  let claimed = false;
  return {
    commandId: "command_pi_session_start",
    nodePrivateRoot: "/private/maia",
    onFailed: () => Effect.void,
    onStarted: () => Effect.void,
    request: { kind: "start" as const },
    sessionId: "session_pi_rpc_test",
    turns: {
      claimNext: () => {
        if (claimed) return Effect.succeed(noTurn);
        claimed = true;
        return Effect.succeed(turn("turn_pi_rpc_test"));
      },
      onCompleted: ({ responseText }: { readonly responseText: string }) =>
        Deferred.succeed(state.completed, responseText),
      onFailed: (failure: {
        readonly reason: string;
        readonly state: string;
      }) => Deferred.succeed(state.failed, failure),
      onInterrupted: (turnId: string) =>
        Deferred.succeed(state.interrupted, turnId),
      onStarted: ({ runtimeTurnId }: { readonly runtimeTurnId: string }) =>
        Deferred.succeed(state.running, runtimeTurnId),
    },
    workspaceId: "workspace_pi_rpc_test",
  };
};

const makeState = Effect.fn("PiRpcSessionTest.makeState")(function* () {
  return {
    completed: yield* Deferred.make<string>(),
    failed: yield* Deferred.make<{
      readonly reason: string;
      readonly state: string;
    }>(),
    interrupted: yield* Deferred.make<string>(),
    running: yield* Deferred.make<string>(),
  };
});

describe("Pi RPC session scheduler", () => {
  it("stops a second live session before claim when shared authorization is fenced", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const first = yield* makeConversation();
          const second = yield* makeConversation();
          const authorizationActive = yield* Ref.make(true);
          const firstStarted = yield* Deferred.make<true>();
          const secondStarted = yield* Deferred.make<true>();
          const secondFailed = yield* Deferred.make<true>();
          const secondInitialClaim = yield* Deferred.make<true>();
          const secondClaims = yield* Ref.make(0);
          const authorizeTurn = Ref.get(authorizationActive).pipe(
            Effect.flatMap((active) =>
              active
                ? Effect.void
                : Effect.fail(
                    piRpcFailure(
                      "command_rejected",
                      "shared authorization cleanup is unknown",
                    ),
                  ),
            ),
          );
          const scheduler = yield* makePiRpcSessionScheduler({
            open: (input) =>
              Effect.succeed({
                authorizeTurn,
                conversation:
                  input.sessionId === "session_pi_first"
                    ? first.conversation
                    : second.conversation,
                executableVersion: "0.84.2",
              }),
          });
          const idleActivation = (input: {
            readonly claimNext: () => Effect.Effect<Turn | undefined>;
            readonly failed: typeof Effect.void;
            readonly sessionId: string;
            readonly started: Deferred.Deferred<true>;
          }) => ({
            commandId: `command_${input.sessionId}`,
            nodePrivateRoot: "/private/maia",
            onFailed: () => input.failed,
            onStarted: () =>
              Deferred.succeed(input.started, true).pipe(Effect.asVoid),
            request: { kind: "start" as const },
            sessionId: input.sessionId,
            turns: {
              claimNext: input.claimNext,
              onCompleted: () => Effect.void,
              onFailed: () => Effect.void,
              onInterrupted: () => Effect.void,
              onStarted: () => Effect.void,
            },
            workspaceId: `workspace_${input.sessionId}`,
          });
          yield* scheduler.schedule(
            idleActivation({
              claimNext: () => Effect.succeed(noTurn),
              failed: Effect.void,
              sessionId: "session_pi_first",
              started: firstStarted,
            }),
          );
          yield* scheduler.schedule(
            idleActivation({
              claimNext: () =>
                Ref.updateAndGet(secondClaims, (value) => value + 1).pipe(
                  Effect.tap(() => Deferred.succeed(secondInitialClaim, true)),
                  Effect.as(noTurn),
                ),
              failed: Deferred.succeed(secondFailed, true).pipe(Effect.asVoid),
              sessionId: "session_pi_second",
              started: secondStarted,
            }),
          );
          yield* Deferred.await(firstStarted);
          yield* Deferred.await(secondStarted);
          yield* Deferred.await(secondInitialClaim);
          yield* Ref.set(authorizationActive, false);
          yield* scheduler.wake("session_pi_second");
          yield* Deferred.await(secondFailed);
          return {
            claims: yield* Ref.get(secondClaims),
            promptAccepted: yield* Deferred.isDone(second.promptAccepted),
          };
        }),
      ),
    );
    expect(result).toEqual({ claims: 1, promptAccepted: false });
  });

  it("persists assistant output only after message_end and agent_settled", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation: fixture.conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(fixture.conversation, state));
          yield* Deferred.await(state.running);
          const assistant = {
            content: "assistant response",
            role: "assistant" as const,
          };
          yield* Deferred.succeed(fixture.messageEnd, {
            message: assistant,
            state: "message_end",
          });
          yield* Effect.yieldNow;
          const beforeSettlement = yield* Deferred.isDone(state.completed);
          yield* Deferred.succeed(fixture.settled, {
            latestMessage: assistant,
            messageEndCount: 2,
            messages: [
              { content: "Conversation only.", role: "user" },
              assistant,
            ],
            state: "agent_settled",
          });
          return {
            beforeSettlement,
            response: yield* Deferred.await(state.completed),
          };
        }),
      ),
    );
    expect(result).toEqual({
      beforeSettlement: false,
      response: "assistant response",
    });
  });

  it("fails closed when settlement arrives without assistant message_end", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation: fixture.conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(fixture.conversation, state));
          yield* Deferred.await(state.running);
          yield* Deferred.succeed(fixture.messageEnd, {
            state: "not_emitted_before_settlement",
          });
          yield* Deferred.succeed(fixture.settled, {
            messageEndCount: 1,
            messages: [{ content: "Conversation only.", role: "user" }],
            state: "agent_settled",
          });
          return yield* Deferred.await(state.failed);
        }),
      ),
    );
    expect(result).toEqual({
      reason: "protocol_invalid",
      state: "outcome-unknown",
      turnId: "turn_pi_rpc_test",
    });
  });

  it("binds interrupt to the one live Pi request and settles interruption", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation: fixture.conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(fixture.conversation, state));
          const runtimeTurnId = yield* Deferred.await(state.running);
          const acknowledged = yield* scheduler.interruptRunningTurn({
            runtimeTurnId,
            sessionId: "session_pi_rpc_test",
          });
          yield* Deferred.succeed(fixture.messageEnd, {
            state: "not_emitted_before_settlement",
          });
          yield* Deferred.succeed(fixture.settled, {
            messageEndCount: 1,
            messages: [{ content: "Conversation only.", role: "user" }],
            state: "agent_settled",
          });
          return {
            aborts: yield* Ref.get(fixture.aborts),
            acknowledged,
            interrupted: yield* Deferred.await(state.interrupted),
            runtimeTurnId,
          };
        }),
      ),
    );
    expect(result.acknowledged).toEqual({ acknowledged: true });
    expect(result.aborts).toHaveLength(1);
    expect(result.aborts[0]).toMatch(/^pi\.abort\.[0-9a-f]{48}$/u);
    expect(result.aborts[0]).not.toBe(result.runtimeTurnId);
    expect(result.interrupted).toBe("turn_pi_rpc_test");
  });

  it("waits for a distinct abort acknowledgement before settling interruption", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const abortCalled = yield* Deferred.make<string>();
          const abortAcknowledged = yield* Deferred.make<true>();
          const conversation: PiRpcConversation = {
            ...fixture.conversation,
            abort: ({ requestId }) =>
              Deferred.succeed(abortCalled, requestId).pipe(
                Effect.andThen(Deferred.await(abortAcknowledged)),
                Effect.as({
                  acknowledged: true as const,
                  requestId,
                  settlement: Deferred.await(fixture.settled),
                }),
              ),
          };
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(conversation, state));
          const promptRequestId = yield* Deferred.await(state.running);
          const interruptFiber = yield* Effect.forkChild(
            scheduler.interruptRunningTurn({
              runtimeTurnId: promptRequestId,
              sessionId: "session_pi_rpc_test",
            }),
          );
          const abortId = yield* Deferred.await(abortCalled);
          yield* Deferred.succeed(fixture.messageEnd, {
            state: "not_emitted_before_settlement",
          });
          yield* Deferred.succeed(fixture.settled, {
            messageEndCount: 1,
            messages: [{ content: "Conversation only.", role: "user" }],
            state: "agent_settled",
          });
          yield* Effect.yieldNow;
          const beforeAck = {
            completed: yield* Deferred.isDone(state.completed),
            interrupted: yield* Deferred.isDone(state.interrupted),
          };
          yield* Deferred.succeed(abortAcknowledged, true);
          const acknowledged = yield* Fiber.join(interruptFiber);
          return {
            abortId,
            acknowledged,
            beforeAck,
            interrupted: yield* Deferred.await(state.interrupted),
            promptRequestId,
          };
        }),
      ),
    );
    expect(result.beforeAck).toEqual({ completed: false, interrupted: false });
    expect(result.abortId).not.toBe(result.promptRequestId);
    expect(result.acknowledged).toEqual({ acknowledged: true });
    expect(result.interrupted).toBe("turn_pi_rpc_test");
  });

  it("fails the turn unknown when an in-flight abort fails after settlement", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const abortCalled = yield* Deferred.make<true>();
          const abortFailure = yield* Deferred.make<never, PiRpcFailure>();
          const conversation: PiRpcConversation = {
            ...fixture.conversation,
            abort: () =>
              Deferred.succeed(abortCalled, true).pipe(
                Effect.andThen(Deferred.await(abortFailure)),
              ),
          };
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(conversation, state));
          const runtimeTurnId = yield* Deferred.await(state.running);
          const interruptFiber = yield* Effect.forkChild(
            Effect.result(
              scheduler.interruptRunningTurn({
                runtimeTurnId,
                sessionId: "session_pi_rpc_test",
              }),
            ),
          );
          yield* Deferred.await(abortCalled);
          yield* Deferred.succeed(fixture.messageEnd, {
            state: "not_emitted_before_settlement",
          });
          yield* Deferred.succeed(fixture.settled, {
            messageEndCount: 1,
            messages: [{ content: "Conversation only.", role: "user" }],
            state: "agent_settled",
          });
          yield* Deferred.fail(
            abortFailure,
            piRpcFailure("request_outcome_unknown", "abort unknown"),
          );
          return {
            completed: yield* Deferred.isDone(state.completed),
            failed: yield* Deferred.await(state.failed),
            interrupt: yield* Fiber.join(interruptFiber),
          };
        }),
      ),
    );
    expect(result.completed).toBe(false);
    expect(result.failed).toEqual({
      reason: "runtime_exited",
      state: "outcome-unknown",
      turnId: "turn_pi_rpc_test",
    });
    expect(result.interrupt).toMatchObject({
      _tag: "Failure",
      failure: { code: "outcome_unknown" },
    });
  });

  it("fails the turn unknown when the interrupt caller is cancelled mid-abort", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const abortCalled = yield* Deferred.make<true>();
          const conversation: PiRpcConversation = {
            ...fixture.conversation,
            abort: () =>
              Deferred.succeed(abortCalled, true).pipe(
                Effect.andThen(Effect.never),
              ),
          };
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.succeed({
                authorizeTurn: Effect.void,
                conversation,
                executableVersion: "0.84.2",
              }),
          });
          yield* scheduler.schedule(activation(conversation, state));
          const runtimeTurnId = yield* Deferred.await(state.running);
          const interruptFiber = yield* Effect.forkChild(
            scheduler.interruptRunningTurn({
              runtimeTurnId,
              sessionId: "session_pi_rpc_test",
            }),
          );
          yield* Deferred.await(abortCalled);
          yield* Fiber.interrupt(interruptFiber);
          yield* Deferred.succeed(fixture.messageEnd, {
            state: "not_emitted_before_settlement",
          });
          yield* Deferred.succeed(fixture.settled, {
            messageEndCount: 1,
            messages: [{ content: "Conversation only.", role: "user" }],
            state: "agent_settled",
          });
          return {
            completed: yield* Deferred.isDone(state.completed),
            failed: yield* Deferred.await(state.failed),
          };
        }),
      ),
    );
    expect(result.completed).toBe(false);
    expect(result.failed).toEqual({
      reason: "runtime_exited",
      state: "outcome-unknown",
      turnId: "turn_pi_rpc_test",
    });
  });

  it("passes the exact persisted native identity to a resume opener", async () => {
    const observed = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const opened = yield* Deferred.make<unknown>();
          const scheduler = yield* makePiRpcSessionScheduler({
            open: (input) =>
              Deferred.succeed(opened, input.request).pipe(
                Effect.andThen(Effect.never),
              ),
          });
          const state = yield* makeState();
          yield* scheduler.schedule({
            ...activation(fixture.conversation, state),
            request: {
              kind: "resume",
              runtimeSessionId: "native-session",
              runtimeThreadId:
                "/private/maia/harness/pi-rpc/native-session/sessions/session.jsonl",
            },
          });
          return yield* Deferred.await(opened);
        }),
      ),
    );
    expect(observed).toEqual({
      kind: "resume",
      runtimeSessionId: "native-session",
      runtimeThreadId:
        "/private/maia/harness/pi-rpc/native-session/sessions/session.jsonl",
    });
  });

  it("continues supervising after expected activation failures", async () => {
    const failures = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const first = yield* Deferred.make<true>();
          const second = yield* Deferred.make<true>();
          const count = yield* Ref.make(0);
          const scheduler = yield* makePiRpcSessionScheduler({
            open: () =>
              Effect.fail(
                piRpcFailure("transport_failed", "expected activation failure"),
              ),
          });
          const failedActivation = (sessionId: string) => ({
            ...activation(fixture.conversation, state),
            onFailed: () =>
              Ref.updateAndGet(count, (value) => value + 1).pipe(
                Effect.flatMap((value) =>
                  Deferred.succeed(value === 1 ? first : second, true),
                ),
              ),
            sessionId,
          });
          yield* scheduler.schedule(failedActivation("session_pi_failure_1"));
          yield* Deferred.await(first);
          yield* scheduler.schedule(failedActivation("session_pi_failure_2"));
          yield* Deferred.await(second);
          return yield* Ref.get(count);
        }),
      ),
    );
    expect(failures).toBe(2);
  });

  it("escalates a durable activation callback failure", async () => {
    const failure = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const supervised = yield* Deferred.make<unknown>();
          const scheduler = yield* makePiRpcSessionScheduler({
            handleSupervisionFailure: (error) =>
              Deferred.succeed(supervised, error),
            open: () =>
              Effect.fail(
                piRpcFailure("transport_failed", "expected activation failure"),
              ),
          });
          yield* scheduler.schedule({
            ...activation(fixture.conversation, state),
            onFailed: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_conflict",
                  "durable callback failed",
                ),
              ),
            sessionId: "session_pi_callback_failure",
          });
          return yield* Deferred.await(supervised);
        }),
      ),
    );
    expect(failure).toMatchObject({ code: "storage_conflict" });
  });

  it("escalates an opener storage failure without recording an expected activation failure", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const supervised = yield* Deferred.make<unknown>();
          const expectedFailure = yield* Ref.make(false);
          const scheduler = yield* makePiRpcSessionScheduler({
            handleSupervisionFailure: (error) =>
              Deferred.succeed(supervised, error),
            open: () =>
              Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "permit database unavailable",
                ),
              ),
          });
          yield* scheduler.schedule({
            ...activation(fixture.conversation, state),
            onFailed: () => Ref.set(expectedFailure, true),
            sessionId: "session_pi_opener_storage_failure",
          });
          return {
            expectedFailure: yield* Ref.get(expectedFailure),
            supervised: yield* Deferred.await(supervised),
          };
        }),
      ),
    );
    expect(result.expectedFailure).toBe(false);
    expect(result.supervised).toMatchObject({ code: "storage_failed" });
  });

  it("escalates an authorization-store read failure before the next claim", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const firstClaim = yield* Deferred.make<true>();
          const supervised = yield* Deferred.make<unknown>();
          const authorizationReads = yield* Ref.make(0);
          const claims = yield* Ref.make(0);
          const scheduler = yield* makePiRpcSessionScheduler({
            handleSupervisionFailure: (error) =>
              Deferred.succeed(supervised, error),
            open: () =>
              Effect.succeed({
                authorizeTurn: Ref.updateAndGet(
                  authorizationReads,
                  (value) => value + 1,
                ).pipe(
                  Effect.flatMap((value) =>
                    value === 1
                      ? Effect.void
                      : Effect.fail(
                          makeNodeRuntimeError(
                            "storage_failed",
                            "authorization database unavailable",
                          ),
                        ),
                  ),
                ),
                conversation: fixture.conversation,
                executableVersion: "0.84.2",
              }),
          });
          const input = activation(fixture.conversation, state);
          yield* scheduler.schedule({
            ...input,
            sessionId: "session_pi_authorization_read_failure",
            turns: {
              ...input.turns,
              claimNext: () =>
                Ref.updateAndGet(claims, (value) => value + 1).pipe(
                  Effect.tap(() => Deferred.succeed(firstClaim, true)),
                  Effect.as(noTurn),
                ),
            },
          });
          yield* Deferred.await(firstClaim);
          yield* scheduler.wake("session_pi_authorization_read_failure");
          return {
            claims: yield* Ref.get(claims),
            supervised: yield* Deferred.await(supervised),
          };
        }),
      ),
    );
    expect(result.claims).toBe(1);
    expect(result.supervised).toMatchObject({ code: "storage_failed" });
  });

  it("cleans up immediately when durable turn start fails before settlement", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeConversation();
          const state = yield* makeState();
          const cleaned = yield* Deferred.make<true>();
          const supervised = yield* Deferred.make<unknown>();
          const scheduler = yield* makePiRpcSessionScheduler({
            handleSupervisionFailure: (error) =>
              Deferred.succeed(supervised, error),
            open: () =>
              Effect.addFinalizer(() => Deferred.succeed(cleaned, true)).pipe(
                Effect.as({
                  authorizeTurn: Effect.void,
                  conversation: fixture.conversation,
                  executableVersion: "0.84.2",
                }),
              ),
          });
          const input = activation(fixture.conversation, state);
          yield* scheduler.schedule({
            ...input,
            sessionId: "session_pi_turn_start_failure",
            turns: {
              ...input.turns,
              onStarted: () =>
                Effect.fail(
                  makeNodeRuntimeError(
                    "storage_conflict",
                    "durable turn start failed",
                  ),
                ),
            },
          });
          const failure = yield* Deferred.await(supervised);
          yield* Deferred.await(cleaned);
          return {
            failure,
            promptSettled: yield* Deferred.isDone(fixture.settled),
          };
        }),
      ),
    );
    expect(result.failure).toMatchObject({ code: "storage_conflict" });
    expect(result.promptSettled).toBe(false);
  });
});
