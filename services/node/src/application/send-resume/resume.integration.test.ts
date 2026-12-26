import { it } from "@effect/vitest";
import {
  EXECUTOR_IDS,
  MAX_TURN_INPUT_BYTES,
  type Turn,
} from "@maiaos/protocol";
import { Effect, Ref } from "effect";
import { describe, expect } from "vitest";

import type {
  ExecutorRuntimeService,
  ExecutorSessionActivationInput,
} from "../../harness/conversation/index.js";
import type {
  PiManagedRuntimeService,
  PiManagedSessionActivationInput,
} from "../../harness/pi-managed/index.js";
import { makeExecutorRegistry } from "../../harness/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  FORK_HANDOFF_TURN_LIMIT,
  parseHandoff,
} from "../../session/handoff/index.js";
import {
  sessionCreateRequestDigest,
  sessionStartRequestDigest,
} from "../../session/storage/record/index.js";
import {
  steerUnsupported,
  testRegistration,
} from "../../testing/fake-runtimes/index.js";
import { sessionPrincipalFixtureWithHeadroom } from "../testing/session-principal.js";

/** A runtime with an explicit resume declaration, recording the requests and turn port it receives. */
const fixture = (
  resume: boolean,
  beforeHistoryRead: Effect.Effect<void, NodeRuntimeError> = Effect.void,
  holdResume = false,
) =>
  Effect.gen(function* () {
    const launches: ExecutorSessionActivationInput[] = [];
    const runtime: ExecutorRuntimeService = {
      activateSession: (input) =>
        Effect.gen(function* () {
          launches.push(input);
          if (holdResume && input.request.kind === "resume") return;
          yield* input.onStarted({
            executableVersion: "1.0.0",
            runtimeSessionId:
              input.request.kind === "resume"
                ? input.request.runtimeSessionId
                : `runtime_${String(launches.length)}`,
            runtimeThreadId:
              input.request.kind === "resume"
                ? input.request.runtimeThreadId
                : `thread_${String(launches.length)}`,
          });
        }),
      interruptRunningTurn: () => Effect.die("No test turn is interrupted."),
      observeSessions: Effect.succeed([]),
      steerRunningTurn: steerUnsupported,
      stopSession: () => Effect.succeed(true),
      wakeSession: () => Effect.void,
    };
    const executors = yield* makeExecutorRegistry([
      testRegistration(EXECUTOR_IDS.codex, runtime, {
        resume,
        turnStart: true,
      }),
    ]);
    const node = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
      beforeHistoryRead,
      executors,
    });
    const connectionId = yield* node.connection(4);
    const created = yield* node.operator({
      method: "session.create",
      parameters: {
        commandId: "command_create",
        connectionId,
        expectedRevision: "0",
        workspaceId: node.workspaceId,
      },
    });
    if (created.method !== "session.create")
      return yield* Effect.die("Expected a created Session.");
    const sessionId = created.session.id;
    yield* node.operator({
      method: "session.start",
      parameters: {
        commandId: "command_start",
        expectedRevision: created.session.revision,
        sessionId,
      },
    });
    return { ...node, launches, sessionId };
  });

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

const launchOf = (node: Fixture, index: number) => {
  const launch = node.launches[index];
  if (launch === undefined) throw new Error("Expected a runtime launch.");
  return launch;
};

const send = (
  node: Pick<Fixture, "database" | "sessionId">,
  commandId: string,
  text: string,
) =>
  Effect.gen(function* () {
    const { session } = yield* node.database.showSession(node.sessionId);
    return {
      method: "turn.send" as const,
      parameters: {
        commandId,
        expectedRevision: session.revision,
        input: { text, type: "text" as const },
        sessionId: node.sessionId,
      },
    };
  });

const takeTurn = (launch: Pick<ExecutorSessionActivationInput, "turns">) =>
  Effect.gen(function* () {
    const turn = yield* launch.turns.claimNext();
    if (turn === undefined) return yield* Effect.die("Expected a queued turn.");
    return turn;
  });

const complete = (
  launch: Pick<ExecutorSessionActivationInput, "turns">,
  turn: Turn,
  responseText: string,
) =>
  launch.turns
    .onStarted({ runtimeTurnId: `runtime_${turn.id}`, turnId: turn.id })
    .pipe(
      Effect.andThen(
        launch.turns.onCompleted({ responseText, turnId: turn.id }),
      ),
    );

const history = (node: Fixture, count = 2, responseText = "Earlier answer.") =>
  Effect.forEach(
    Array.from({ length: count }, (_, index) => index),
    (index) =>
      Effect.gen(function* () {
        yield* node.operator(
          yield* send(
            node,
            `history_${String(index)}`,
            `Earlier question ${String(index)}.`,
          ),
        );
        const turn = yield* takeTurn(launchOf(node, 0));
        yield* complete(launchOf(node, 0), turn, responseText);
      }),
    { discard: true },
  );

const endSession = (node: Fixture, state: "failed" | "stopped") =>
  Effect.gen(function* () {
    if (state === "failed") {
      yield* launchOf(node, 0).onFailed("runtime_exited", {
        code: "runtime_exited",
        message: "The test runtime ended.",
      });
    } else {
      const { session } = yield* node.database.showSession(node.sessionId);
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_stop",
          expectedRevision: session.revision,
          sessionId: node.sessionId,
        },
      });
    }
    expect(
      (yield* node.database.showSession(node.sessionId)).session.state,
    ).toBe(state);
  });

describe("public send resumes by executor capability", () => {
  it.effect(
    "restarts after a definitive native refusal and delivers the retained turn once with history",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture(true, Effect.void, true);
        yield* history(node);
        yield* endSession(node, "stopped");
        const request = yield* send(node, "command_send", "Continue the work.");
        const sent = yield* node.operator(request);
        const resume = launchOf(node, 1);
        expect(resume.request.kind).toBe("resume");
        yield* resume.onResumeUnavailable ??
          Effect.die("Expected a restart callback.");
        const restart = launchOf(node, 2);
        expect(restart.request.kind).toBe("start");
        expect(restart.sessionId).toBe(node.sessionId);
        const turn = yield* takeTurn(restart);
        expect(parseHandoff(turn.input.text, node.sessionId)).toMatchObject({
          message: request.parameters.input.text,
          turns: expect.stringContaining("Earlier answer."),
        });
        expect(sent).toMatchObject({
          turn: { id: turn.id, input: request.parameters.input },
        });
        expect(yield* node.operator(request)).toMatchObject({
          delivery: "duplicate",
          turn: { id: turn.id },
        });
        yield* resume.onResumeUnavailable ?? Effect.void;
        expect(node.launches).toHaveLength(3);
      }).pipe(Effect.scoped),
  );

  it.effect("ignores a late native refusal after a later stop and resume", () =>
    Effect.gen(function* () {
      const node = yield* fixture(true, Effect.void, true);
      yield* history(node, 1);
      yield* endSession(node, "stopped");
      yield* node.operator(yield* send(node, "command_send", "Continue."));
      const old = launchOf(node, 1);
      yield* node.operator({
        method: "session.stop",
        parameters: {
          commandId: "command_later_stop",
          expectedRevision: (yield* node.database.showSession(node.sessionId))
            .session.revision,
          sessionId: node.sessionId,
        },
      });
      yield* node.operator({
        method: "session.resume",
        parameters: {
          commandId: "command_later_resume",
          expectedRevision: (yield* node.database.showSession(node.sessionId))
            .session.revision,
          sessionId: node.sessionId,
        },
      });
      const before = yield* node.database.showSession(node.sessionId);
      yield* old.onResumeUnavailable ??
        Effect.die("Expected a restart callback.");
      expect(yield* node.database.showSession(node.sessionId)).toEqual(before);
      expect(node.launches).toHaveLength(3);
    }).pipe(Effect.scoped),
  );

  (["stopped", "failed"] as const).forEach((state) => {
    it.effect(`resumes a ${state} Session natively when declared`, () =>
      Effect.gen(function* () {
        const node = yield* fixture(true);
        yield* history(node);
        yield* endSession(node, state);
        const request = yield* send(node, "command_send", "Continue the work.");
        const result = yield* node.operator(request);
        expect(launchOf(node, 1).request).toEqual({
          kind: "resume",
          runtimeSessionId: "runtime_1",
          runtimeThreadId: "thread_1",
        });
        const turn = yield* takeTurn(launchOf(node, 1));
        expect(turn.input.text).toBe(request.parameters.input.text);
        const retry = yield* node.operator(request);
        expect(retry).toMatchObject({ delivery: "duplicate" });
        expect(result).toMatchObject({
          turn: { id: turn.id, sessionId: node.sessionId },
        });
        expect(node.launches).toHaveLength(2);
      }).pipe(Effect.scoped),
    );

    it.effect(
      `restarts the same ${state} Session when native resume is absent`,
      () =>
        Effect.gen(function* () {
          const node = yield* fixture(false);
          yield* history(node);
          yield* endSession(node, state);
          const request = yield* send(
            node,
            "command_send",
            "Continue the work.",
          );
          yield* node.operator(request);
          expect(launchOf(node, 1).request).toEqual({ kind: "start" });
          expect(launchOf(node, 1).sessionId).toBe(node.sessionId);
          const retry = yield* node.operator(request);
          expect(retry).toMatchObject({ delivery: "duplicate" });
          expect(node.launches).toHaveLength(2);
        }).pipe(Effect.scoped),
    );
  });

  it.effect(
    "hands bounded durable history to the first restart turn once, keeping the stored message unchanged",
    () =>
      Effect.gen(function* () {
        const node = yield* fixture(false);
        yield* history(
          node,
          FORK_HANDOFF_TURN_LIMIT + 2,
          "Recent answer é. ".repeat(40),
        );
        yield* endSession(node, "stopped");
        const request = yield* send(node, "command_send", "Continue the work.");
        const sent = yield* node.operator(request);
        const launch = launchOf(node, 1);
        const first = yield* takeTurn(launch);
        const handed = parseHandoff(first.input.text, node.sessionId);
        expect(handed).toMatchObject({
          message: request.parameters.input.text,
          truncated: true,
        });
        expect(handed?.turns).toContain("Earlier question 101.");
        expect(handed?.turns).toContain("Recent answer é.");
        expect(handed?.turns).not.toContain("Earlier question 0.");
        expect(Buffer.byteLength(first.input.text, "utf8")).toBeLessThanOrEqual(
          MAX_TURN_INPUT_BYTES,
        );
        expect(sent).toMatchObject({
          turn: { input: request.parameters.input },
        });
        expect((yield* node.database.showTurn(first.id)).turn.input).toEqual(
          request.parameters.input,
        );
        yield* complete(launch, first, "The work continued.");
        yield* node.operator(yield* send(node, "command_next", "Next step."));
        expect((yield* takeTurn(launch)).input.text).toBe("Next step.");
        const retried = yield* node.operator(request);
        expect(retried).toMatchObject({
          delivery: "duplicate",
          turn: { id: first.id },
        });
        expect(node.launches).toHaveLength(2);
      }).pipe(Effect.scoped),
  );

  it.effect("keeps history pending after its first read fails", () =>
    Effect.gen(function* () {
      const unavailable = yield* Ref.make(false);
      const beforeHistoryRead = Ref.get(unavailable).pipe(
        Effect.flatMap((failed) =>
          failed
            ? Effect.fail(
                makeNodeRuntimeError(
                  "storage_failed",
                  "The test history read failed.",
                ),
              )
            : Effect.void,
        ),
      );
      const node = yield* fixture(false, beforeHistoryRead);
      yield* history(node);
      yield* endSession(node, "stopped");
      const sent = yield* node.operator(
        yield* send(node, "command_send", "Continue."),
      );
      const launch = launchOf(node, 1);
      yield* Ref.set(unavailable, true);
      expect(yield* Effect.flip(launch.turns.claimNext())).toMatchObject({
        code: "storage_failed",
      });
      yield* Ref.set(unavailable, false);
      if (sent.method !== "turn.send")
        return yield* Effect.die("Expected a turn send.");
      yield* launch.turns.onFailed({
        reason: "runtime_failed",
        state: "failed",
        turnId: sent.turn.id,
      });
      yield* node.operator(yield* send(node, "command_next", "Next step."));
      const next = yield* takeTurn(launch);
      expect(parseHandoff(next.input.text, node.sessionId)).toMatchObject({
        message: "Next step.",
        turns: expect.stringContaining("Earlier answer."),
      });
    }).pipe(Effect.scoped),
  );
});

/** A managed Session with durable completed work, stopped without a native thread to reopen. */
const managedFixture = (restoresHistory: boolean) =>
  Effect.gen(function* () {
    const launches: PiManagedSessionActivationInput[] = [];
    const pi: PiManagedRuntimeService = {
      ...(restoresHistory ? { restoresHistory: true as const } : {}),
      activateSession: (input) =>
        Effect.gen(function* () {
          launches.push(input);
          yield* input.onStarted({
            executableVersion: "1.0.0",
            runtimeSessionId: "runtime_new",
            runtimeThreadId: "thread_new",
          });
        }),
      interruptRunningTurn: () => Effect.die("No turn is interrupted."),
      stopSession: () => Effect.succeed(true),
      wakeSession: () => Effect.void,
    };
    const node = yield* sessionPrincipalFixtureWithHeadroom(Effect.void, {
      pi,
    });
    const parameters = {
      commandId: "command_create",
      expectedRevision: "0" as const,
      workspaceId: node.workspaceId,
    };
    const { session } = yield* node.database.createSession({
      actorId: "actor_local_user",
      parameters,
      requestDigest: sessionCreateRequestDigest(parameters),
    });
    const sessionId = session.id;
    const start = {
      commandId: "command_start",
      expectedRevision: session.revision,
      sessionId,
    };
    yield* node.database.startSession({
      actorId: "actor_local_user",
      parameters: start,
      provider: {
        model: "test/model",
        poolId: "pool_test",
        providerId: "test",
      },
      requestDigest: sessionStartRequestDigest(start),
    });
    yield* node.database.claimQueuedSessionActivation(sessionId);
    yield* node.database.completeSessionActivation({
      executableVersion: "1.0.0",
      runtimeSessionId: "runtime_old",
      runtimeThreadId: "thread_old",
      sessionId,
    });
    const context = { ...node, launches, sessionId };
    const sent = yield* node.operator(
      yield* send(context, "command_history", "Earlier question."),
    );
    if (sent.method !== "turn.send")
      return yield* Effect.die("Expected a turn send.");
    yield* node.database.claimNextQueuedTurn(sessionId);
    yield* node.database.markTurnRunning({
      runtimeTurnId: "runtime_turn",
      turnId: sent.turn.id,
    });
    yield* node.database.completeTurn({
      responseText: "Earlier answer.",
      turnId: sent.turn.id,
    });
    const stopped = yield* node.database.showSession(sessionId);
    yield* node.operator({
      method: "session.stop",
      parameters: {
        commandId: "command_stop",
        expectedRevision: stopped.session.revision,
        sessionId,
      },
    });
    node.raw
      .prepare(
        "UPDATE session_runtime_activations SET runtime_session_id = NULL, runtime_thread_id = NULL, executable_version = NULL WHERE session_id = ?",
      )
      .run(sessionId);
    return context;
  });

describe("public send without a managed runtime thread", () => {
  ([false, true] as const).forEach((restoresHistory) => {
    it.effect(
      `starts with history restored ${restoresHistory ? "by the runtime" : "by the Node"}`,
      () =>
        Effect.gen(function* () {
          const node = yield* managedFixture(restoresHistory);
          const sent = yield* node.operator(
            yield* send(node, "command_send", "Continue."),
          );
          const launch = node.launches[0];
          if (launch === undefined)
            return yield* Effect.die("Expected a managed launch.");
          expect(launch.request).toEqual({ kind: "start" });
          expect(launch.sessionId).toBe(node.sessionId);
          const turn = yield* takeTurn(launch);
          if (restoresHistory) expect(turn.input.text).toBe("Continue.");
          else
            expect(parseHandoff(turn.input.text, node.sessionId)).toMatchObject(
              {
                message: "Continue.",
                turns: expect.stringContaining("Earlier answer."),
              },
            );
          expect(sent).toMatchObject({
            turn: { input: { text: "Continue." } },
          });
        }).pipe(Effect.scoped),
    );
  });
});
