import {
  type LocalNodeRequestEnvelope,
  MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  operationParametersJsonSchemas,
} from "@maiaos/protocol";
import { MAIA_FEATURE_OPERATIONS } from "@maiaos/protocol/feature-registry";
import { Deferred, Effect, Exit, Fiber, Ref, type Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../../errors/index.js";

import { makeLocalNodeRequestExecutor } from "./executor.js";

const CREDENTIAL = "executor_test_credential";

const requestOf = (method: string): LocalNodeRequestEnvelope => ({
  kind: "request",
  messageId: `executor_request_${method}`,
  payload: { method, parameters: {} } as LocalNodeRequestEnvelope["payload"],
  protocolVersion: "maia.protocol/v1alpha1",
});

/** A read and a mutation, as the registry marks them. */
const read = requestOf("workspace.context.show");
const mutation = requestOf("session.archive");
const stop = requestOf("session.stop");
const failing = requestOf("session.list");

/** A long poll: the request asks the Node to hold it, by a wait parameter. */
const longPollOf = (
  method: string,
  parameter = "waitMilliseconds",
): LocalNodeRequestEnvelope => ({
  ...requestOf(method),
  payload: {
    method,
    parameters: { [parameter]: 4000 },
  } as LocalNodeRequestEnvelope["payload"],
});

type ParametersSchema = {
  readonly anyOf?: readonly ParametersSchema[];
  readonly properties?: Readonly<Record<string, unknown>>;
};

const waitParametersOf = (schema: ParametersSchema): readonly string[] => [
  ...Object.keys(schema.properties ?? {}).filter((name) => /wait/iu.test(name)),
  ...(schema.anyOf ?? []).flatMap(waitParametersOf),
];

/**
 * Each wait parameter the protocol declares, with its operation: a request
 * parameter with "wait" in its name, read from the request schemas the Node
 * validates. The registry has no field for a held request.
 */
const declaredWaits = () =>
  Object.entries(
    operationParametersJsonSchemas() as Readonly<
      Record<string, ParametersSchema>
    >,
  ).flatMap(([method, schema]) =>
    [...new Set(waitParametersOf(schema))].map((parameter) => ({
      method,
      parameter,
    })),
  );

/** An executor whose six slots belong to handlers that never end. */
const makeFixture = Effect.gen(function* () {
  const started = yield* Deferred.make<boolean>();
  const active = yield* Ref.make(0);
  /** The method of each handler that got a slot, in the order they ran. */
  const ran = yield* Ref.make<readonly string[]>([]);
  const release = yield* Deferred.make<true>();
  const executeRequest = makeLocalNodeRequestExecutor({
    executeControlRequest: (payload) =>
      Ref.updateAndGet(active, (count) => count + 1).pipe(
        Effect.tap(() => Ref.update(ran, (all) => [...all, payload.method])),
        Effect.tap((count) =>
          count === 6 ? Deferred.succeed(started, true) : Effect.void,
        ),
        Effect.andThen(
          payload.method === failing.payload.method
            ? Effect.fail(makeNodeRuntimeError("internal_error", "Failed."))
            : Deferred.await(release),
        ),
        Effect.andThen(Effect.never),
        Effect.ensuring(Ref.update(active, (count) => count - 1)),
      ),
    localCredential: CREDENTIAL,
    status: () => Effect.die("Status is not requested by this fixture."),
  });
  const workers = yield* Effect.forEach(Array.from({ length: 6 }), () =>
    executeRequest(mutation, CREDENTIAL).pipe(Effect.forkScoped),
  );
  yield* Deferred.await(started);
  return { active, executeRequest, ran, workers };
});

const runTest = <TValue, TError>(
  program: Effect.Effect<TValue, TError, Scope.Scope>,
) =>
  Effect.runPromise(
    Effect.scoped(program).pipe(Effect.provide(TestClock.layer())),
  );

const terminalWaitRequest = (timeoutMs?: number): LocalNodeRequestEnvelope => ({
  kind: "request",
  messageId: "executor_terminal_wait",
  payload: {
    method: "terminal.wait",
    parameters: {
      terminalId: "terminal_01",
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      until: "exit",
    },
  },
  protocolVersion: "maia.protocol/v1alpha1",
});

describe("transport-neutral request executor", () => {
  it("preserves independent six-permit transports and reserved IPC control", () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const http = yield* makeFixture;
          const ipc = yield* makeFixture;
          expect(yield* Ref.get(http.active)).toBe(6);
          expect(yield* Ref.get(ipc.active)).toBe(6);
          // A long poll does not wait: the full limit refuses it at once.
          yield* Effect.forEach([http, ipc], (fixture) =>
            fixture.executeRequest(longPollOf("session.wait"), CREDENTIAL).pipe(
              Effect.map((outcome) => {
                expect(outcome.rejected).toBe("saturated");
                expect(outcome.response.payload).toMatchObject({
                  error: { code: "saturated", saturation: "admission" },
                });
              }),
            ),
          );
          expect(
            (yield* ipc.executeRequest(
              read,
              "wrong_credential",
              undefined,
              "control",
            )).rejected,
          ).toBe("authentication_failed");
          expect(
            (yield* ipc.executeRequest(read, CREDENTIAL, undefined, "control"))
              .rejected,
          ).toBe("frame_invalid");
          expect(
            (yield* ipc.executeRequest(
              requestOf("node.shutdown"),
              CREDENTIAL,
              undefined,
              "control",
            )).stop,
          ).toBe(true);
          yield* Effect.forEach(
            [...http.workers, ...ipc.workers],
            Fiber.interrupt,
          );
          expect(yield* Ref.get(http.active)).toBe(0);
          expect(yield* Ref.get(ipc.active)).toBe(0);
        }),
      ).pipe(Effect.timeout("3 seconds")),
    ));

  // The guardrail for the class: the next operation refused for contention
  // with no wait fails here by its registry descriptor, with no list to keep.
  it("refuses no operation of the registry at the full limit before its wait ran out, and a long poll at once", () =>
    runTest(
      Effect.gen(function* () {
        const { executeRequest } = yield* makeFixture;
        const refusedEarly = yield* Ref.make<readonly string[]>([]);
        yield* Effect.forEach(
          MAIA_FEATURE_OPERATIONS.map(({ method }) => method),
          (method) =>
            Effect.gen(function* () {
              const waiting = yield* Effect.forkChild(
                executeRequest(requestOf(method), CREDENTIAL).pipe(
                  Effect.tap(({ rejected }) =>
                    rejected === "saturated"
                      ? Ref.update(refusedEarly, (methods) => [
                          ...methods,
                          method,
                        ])
                      : Effect.void,
                  ),
                  Effect.exit,
                ),
              );
              yield* TestClock.adjust("2999 millis");
              yield* Fiber.interrupt(waiting);
            }),
          { discard: true },
        );
        expect(yield* Ref.get(refusedEarly)).toStrictEqual([]);
        // The one exception: a request that asks for a hold, whatever its method.
        const polls = yield* Effect.forEach(
          ["session.wait", "turn.wait", read.payload.method],
          (method) => executeRequest(longPollOf(method), CREDENTIAL),
        );
        expect(polls.map(({ rejected }) => rejected)).toStrictEqual(
          polls.map(() => "saturated"),
        );
      }),
    ));

  // The guardrail for the exception: a wait parameter the rule does not know
  // (a new name, or one dropped from the rule) fails here by its operation.
  it("refuses at once, at the full limit, a request that carries any wait parameter the protocol declares", () =>
    runTest(
      Effect.gen(function* () {
        const { executeRequest } = yield* makeFixture;
        const waits = declaredWaits();
        expect(waits).toContainEqual({
          method: "session.wait",
          parameter: "waitMilliseconds",
        });
        expect(waits).toContainEqual({
          method: "node.remote.install.confirm",
          parameter: "waitMs",
        });
        const waited = yield* Ref.make<readonly string[]>([]);
        yield* Effect.forEach(
          waits,
          ({ method, parameter }) =>
            Effect.gen(function* () {
              const poll = yield* Effect.forkChild(
                executeRequest(longPollOf(method, parameter), CREDENTIAL),
              );
              yield* TestClock.adjust("1 millis");
              const exit = poll.pollUnsafe();
              const refused =
                exit !== undefined &&
                Exit.isSuccess(exit) &&
                exit.value.rejected === "saturated";
              if (!refused)
                yield* Ref.update(waited, (found) => [
                  ...found,
                  `${method} ${parameter}`,
                ]);
              yield* Fiber.interrupt(poll);
            }),
          { discard: true },
        );
        expect(yield* Ref.get(waited)).toStrictEqual([]);
      }),
    ));

  // Waiting reads must not starve an operation that changes state: it waits in
  // the same line, keeps its place and wakes in the order it came.
  it("serves a session.stop that came while eleven reads wait, in its turn, and refuses the thirteenth caller", () =>
    runTest(
      Effect.gen(function* () {
        const { executeRequest, ran, workers } = yield* makeFixture;
        const reads = yield* Effect.forEach(Array.from({ length: 11 }), () =>
          Effect.forkChild(executeRequest(read, CREDENTIAL)).pipe(
            Effect.tap(() => Effect.yieldNow),
          ),
        );
        const stopped = yield* Effect.forkChild(
          executeRequest(stop, CREDENTIAL),
        );
        yield* TestClock.adjust("1 millis");
        // It waits its turn: the limit does not refuse it while reads wait.
        expect(stopped.pollUnsafe()).toBeUndefined();
        expect((yield* executeRequest(mutation, CREDENTIAL)).rejected).toBe(
          "saturated",
        );
        // Six slots free: the six reads that came first run.
        yield* Effect.forEach(workers, Fiber.interrupt);
        yield* TestClock.adjust("1 millis");
        expect((yield* Ref.get(ran)).slice(6)).toStrictEqual(
          Array.from({ length: 6 }, () => read.payload.method),
        );
        // They end: the five reads left and the stop run.
        yield* Effect.forEach(reads.slice(0, 6), Fiber.interrupt);
        yield* TestClock.adjust("1 millis");
        expect((yield* Ref.get(ran)).slice(12)).toStrictEqual([
          ...Array.from({ length: 5 }, () => read.payload.method),
          stop.payload.method,
        ]);
        expect(stopped.pollUnsafe()).toBeUndefined();
      }),
    ));

  it("serves a waiting read once a slot frees, and refuses it saturated once its wait ran out", () =>
    runTest(
      Effect.gen(function* () {
        const { active, executeRequest, workers } = yield* makeFixture;
        const late = yield* Effect.forkChild(executeRequest(read, CREDENTIAL));
        yield* TestClock.adjust("3 seconds");
        const refused = yield* Fiber.join(late);
        expect(refused.rejected).toBe("saturated");
        expect(refused.response.payload).toMatchObject({
          error: { code: "saturated", saturation: "admission" },
        });
        const served = yield* Effect.forkChild(
          executeRequest(read, CREDENTIAL),
        );
        yield* TestClock.adjust("2999 millis");
        expect(yield* Ref.get(active)).toBe(6);
        yield* Effect.forEach(workers.slice(0, 1), Fiber.interrupt);
        yield* TestClock.adjust("1 millis");
        // The read took the freed slot: it runs, and was not refused.
        expect(yield* Ref.get(active)).toBe(6);
        expect(served.pollUnsafe()).toBeUndefined();
      }),
    ));

  it("keeps twelve reads waiting, refuses the thirteenth at once, and holds nothing after reads end, fail or are interrupted", () =>
    runTest(
      Effect.gen(function* () {
        const { active, executeRequest, workers } = yield* makeFixture;
        const waiting = yield* Effect.forEach(Array.from({ length: 12 }), () =>
          Effect.forkChild(executeRequest(read, CREDENTIAL)),
        );
        yield* TestClock.adjust("1 millis");
        expect((yield* executeRequest(read, CREDENTIAL)).rejected).toBe(
          "saturated",
        );
        expect(waiting.every((fiber) => fiber.pollUnsafe() === undefined)).toBe(
          true,
        );
        // Six end by interruption while they wait; the other six run out of time.
        yield* Effect.forEach(waiting.slice(0, 6), Fiber.interrupt);
        yield* TestClock.adjust("3 seconds");
        expect(
          (yield* Effect.forEach(waiting.slice(6), Fiber.join)).map(
            (outcome) => outcome.rejected,
          ),
        ).toStrictEqual(Array.from({ length: 6 }, () => "saturated"));
        // The handlers end by interruption; a read that fails gives its slot back.
        yield* Effect.forEach(workers, Fiber.interrupt);
        expect(
          yield* Effect.flip(executeRequest(failing, CREDENTIAL)),
        ).toMatchObject({ code: "internal_error" });
        expect(yield* Ref.get(active)).toBe(0);
        // Every slot and place is free again: six run, twelve wait.
        const again = yield* Effect.forEach(Array.from({ length: 18 }), () =>
          Effect.forkChild(executeRequest(read, CREDENTIAL)),
        );
        yield* TestClock.adjust("1 millis");
        expect(yield* Ref.get(active)).toBe(6);
        expect(again.every((fiber) => fiber.pollUnsafe() === undefined)).toBe(
          true,
        );
        expect((yield* executeRequest(read, CREDENTIAL)).rejected).toBe(
          "saturated",
        );
      }),
    ));

  it("admits terminal.wait in its own bounded pool without starving ordinary reads", () =>
    runTest(
      Effect.gen(function* () {
        const activeWaits = yield* Ref.make(0);
        const executeRequest = makeLocalNodeRequestExecutor({
          executeControlRequest: (payload) => {
            if (payload.method === "terminal.wait")
              return Ref.update(activeWaits, (count) => count + 1).pipe(
                Effect.andThen(Effect.never),
                Effect.ensuring(Ref.update(activeWaits, (count) => count - 1)),
              );
            return Effect.succeed({
              items: [],
              method: "terminal.list" as const,
            });
          },
          localCredential: CREDENTIAL,
          status: () => Effect.die("Status is not requested by this fixture."),
        });
        const waits = yield* Effect.forEach(
          Array.from({ length: MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL }),
          (_, index) =>
            Effect.forkChild(
              executeRequest(
                terminalWaitRequest(index % 2 === 0 ? undefined : 10_000),
                CREDENTIAL,
              ),
            ).pipe(Effect.tap(() => Effect.yieldNow)),
        );
        expect(yield* Ref.get(activeWaits)).toBe(
          MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
        );
        // 33rd terminal.wait saturates at once while ordinary reads stay unblocked.
        expect(
          (yield* executeRequest(terminalWaitRequest(), CREDENTIAL)).rejected,
        ).toBe("saturated");
        const listOutcome = yield* executeRequest(
          requestOf("terminal.list"),
          CREDENTIAL,
        );
        expect(listOutcome.rejected).toBeUndefined();
        expect(listOutcome.response.payload.ok).toBe(true);
        yield* Effect.forEach(waits, Fiber.interrupt);
        expect(yield* Ref.get(activeWaits)).toBe(0);
      }),
    ));
});
