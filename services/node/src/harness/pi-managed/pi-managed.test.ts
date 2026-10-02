import { it } from "@effect/vitest";
import type { SessionShowResult } from "@maiaos/protocol";
import { Deferred, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { operationChannelFixture } from "../../testing/pi-managed-operation-channel.js";

import { acquireManagedPiWorkerSession } from "./session-launch.js";

const binding = {
  definitionRef: {
    contentDigest: `sha256:${"a".repeat(64)}`,
    key: "reader",
    version: "1",
  },
  grantRevision: "1",
  sessionId: "session_1",
  sessionRevision: "1",
  workspaceId: "workspace_1",
  workspaceRevision: "1",
};
const request = {
  method: "session.show",
  requestId: "read_1",
  schemaVersion: "maia.agent-worker-operation/v1",
};

it.effect(
  "rejects a mismatched trusted binding before acquiring a process",
  () =>
    Effect.gen(function* () {
      const f = yield* operationChannelFixture;
      const result = yield* Effect.exit(
        acquireManagedPiWorkerSession({
          ...f.input,
          readAuthority: {
            binding: { ...binding, sessionId: "other" },
            database: {
              dispatchAgentSessionShow: () => Effect.die("must not dispatch"),
            },
          },
        }),
      );
      expect(result._tag).toBe("Failure");
      expect(f.launches()).toBe(0);
    }).pipe(Effect.scoped),
);

it.effect(
  "preserves ordinary event routing and rejects unbound read requests",
  () =>
    Effect.gen(function* () {
      const f = yield* operationChannelFixture;
      const worker = yield* acquireManagedPiWorkerSession(f.input);
      const pending = yield* worker.openRequest({
        requestId: "shutdown_1",
        type: "shutdown",
      });
      expect(JSON.parse(Buffer.from(yield* f.nextWrite).toString())).toEqual({
        requestId: "shutdown_1",
        type: "shutdown",
      });
      const event = { requestId: "shutdown_1", type: "shutdown.complete" };
      yield* f.send(event);
      expect(yield* pending.next).toEqual(event);
      yield* pending.close;
      yield* f.send(request);
      expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
      expect(yield* Queue.size(f.writes)).toBe(0);
    }).pipe(Effect.scoped),
);

it.effect("rejects a forged target without reaching storage", () =>
  Effect.gen(function* () {
    const f = yield* operationChannelFixture;
    const worker = yield* acquireManagedPiWorkerSession({
      ...f.input,
      readAuthority: {
        binding,
        database: {
          dispatchAgentSessionShow: () => Effect.die("must not dispatch"),
        },
      },
    });
    yield* f.send({ ...request, sessionId: "other" });
    expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
    expect(yield* Queue.size(f.writes)).toBe(0);
  }).pipe(Effect.scoped),
);

describe.each(["owner", "exit", "deadline"] as const)(
  "%s fence",
  (boundary) => {
    it.effect(
      "interrupts the admitted read, emits no reply, and cleans up once",
      () =>
        Effect.gen(function* () {
          const f = yield* operationChannelFixture;
          const scope = yield* Scope.make();
          const entered = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          let calls = 0;
          const worker = yield* acquireManagedPiWorkerSession({
            ...f.input,
            readAuthority: {
              binding,
              database: {
                dispatchAgentSessionShow: () =>
                  Effect.gen(function* () {
                    calls += 1;
                    yield* Deferred.succeed(entered, true);
                    return yield* Effect.never;
                  }).pipe(
                    Effect.onInterrupt(() =>
                      Deferred.succeed(interrupted, true),
                    ),
                  ),
              },
            },
          }).pipe(Scope.provide(scope));
          yield* f.send(request);
          yield* Deferred.await(entered);
          if (boundary === "exit") yield* f.exit;
          if (boundary === "deadline") {
            yield* TestClock.adjust("4999 millis");
            expect(yield* Deferred.isDone(interrupted)).toBe(false);
            yield* TestClock.adjust("1 millis");
          }
          if (boundary === "owner") yield* Scope.close(scope, Exit.void);
          yield* Deferred.await(interrupted);
          const failure = yield* Effect.forkChild(Effect.exit(worker.failure));
          expect((yield* Fiber.join(failure))._tag).toBe("Failure");
          yield* Scope.close(scope, Exit.void);
          expect(
            (yield* Effect.exit(
              worker.openRequest({ requestId: "late", type: "shutdown" }),
            ))._tag,
          ).toBe("Failure");
          expect(calls).toBe(1);
          expect(yield* Queue.size(f.writes)).toBe(0);
          expect(f.cleanups()).toBe(1);
        }).pipe(Effect.scoped),
    );
  },
);

const result: SessionShowResult = {
  method: "session.show",
  session: {
    createdAt: "2026-01-01T00:00:00Z",
    id: binding.sessionId,
    projectId: "project_1",
    revision: "1",
    schemaVersion: 4,
    state: "idle",
    updatedAt: "2026-01-01T00:00:00Z",
    workspaceId: binding.workspaceId,
    workspaceRevision: "1",
  },
};
const command = { requestId: "ordinary", type: "shutdown" } as const;

describe.each(["empty", "complete", "truncated"] as const)(
  "%s stdout EOF",
  (ending) => {
    it.effect(
      "fails pending requests and fences later writes while process exit stays pending",
      () =>
        Effect.gen(function* () {
          const f = yield* operationChannelFixture;
          const scope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
          const worker = yield* acquireManagedPiWorkerSession(f.input).pipe(
            Scope.provide(scope),
          );
          const pending = yield* worker.openRequest(command);
          yield* f.nextWrite;
          if (ending === "complete") {
            const event = {
              requestId: command.requestId,
              type: "shutdown.complete",
            };
            yield* f.send(event);
            expect(yield* pending.next).toEqual(event);
          }
          const waiting = yield* Effect.forkChild(Effect.exit(pending.next));
          if (ending === "truncated")
            yield* f.sendBytes(Buffer.from('{"requestId":'));
          yield* f.endOutput;
          const failure = yield* Effect.result(worker.failure);
          expect(failure).toMatchObject({
            _tag: "Failure",
            failure: {
              code:
                ending === "truncated" ? "frame_invalid" : "transport_failed",
            },
          });
          expect((yield* Fiber.join(waiting))._tag).toBe("Failure");
          expect(
            (yield* Effect.exit(
              worker.openRequest({ ...command, requestId: "late" }),
            ))._tag,
          ).toBe("Failure");
          expect(yield* f.hasExited).toBe(false);
          expect(f.cleanups()).toBe(0);
          yield* Scope.close(scope, Exit.void);
          yield* worker.cleanup;
          expect(f.cleanups()).toBe(1);
          expect(yield* Queue.size(f.writes)).toBe(0);
        }).pipe(Effect.scoped),
    );
  },
);

it.effect("clean EOF interrupts an ordinary command blocked in stdin", () =>
  Effect.gen(function* () {
    const f = yield* operationChannelFixture;
    const writing = yield* Deferred.make<true>();
    const interrupted = yield* Deferred.make<true>();
    yield* f.gateWrites(
      Deferred.succeed(writing, true).pipe(
        Effect.andThen(Effect.never),
        Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
      ),
    );
    const worker = yield* acquireManagedPiWorkerSession(f.input);
    const pending = yield* Effect.forkChild(
      Effect.exit(worker.openRequest(command)),
    );
    yield* Deferred.await(writing);
    yield* f.endOutput;
    yield* Deferred.await(interrupted);
    expect((yield* Fiber.join(pending))._tag).toBe("Failure");
    expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
    expect(yield* f.hasExited).toBe(false);
    expect(yield* Queue.size(f.writes)).toBe(0);
  }).pipe(Effect.scoped),
);

describe.each(["owner", "exit", "deadline"] as const)(
  "%s blocked reply",
  (boundary) => {
    it.effect(
      "interrupts the write and fences a contending command without renewing the read deadline",
      () =>
        Effect.gen(function* () {
          const f = yield* operationChannelFixture;
          const scope = yield* Scope.make();
          yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
          const dispatched = yield* Deferred.make<true>();
          const releaseRead = yield* Deferred.make<true>();
          const writing = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          const releaseWrite = yield* Deferred.make<true>();
          let calls = 0;
          let writes = 0;
          yield* f.gateWrites(
            Effect.gen(function* () {
              writes += 1;
              yield* Deferred.succeed(writing, true);
              yield* Deferred.await(releaseWrite);
            }).pipe(
              Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
            ),
          );
          const worker = yield* acquireManagedPiWorkerSession({
            ...f.input,
            readAuthority: {
              binding,
              database: {
                dispatchAgentSessionShow: () =>
                  Effect.gen(function* () {
                    calls += 1;
                    yield* Deferred.succeed(dispatched, true);
                    yield* Deferred.await(releaseRead);
                    return result;
                  }),
              },
            },
          }).pipe(Scope.provide(scope));
          yield* f.send(request);
          yield* Deferred.await(dispatched);
          yield* TestClock.adjust("3 seconds");
          yield* Deferred.succeed(releaseRead, true);
          yield* Deferred.await(writing);
          const contender = yield* Effect.forkChild(
            Effect.exit(worker.openRequest(command)),
          );
          yield* TestClock.adjust("1999 millis");
          expect(yield* Deferred.isDone(interrupted)).toBe(false);
          expect(writes).toBe(1);
          if (boundary === "deadline") yield* TestClock.adjust("1 millis");
          if (boundary === "exit") yield* f.exit;
          if (boundary === "owner") yield* Scope.close(scope, Exit.void);
          yield* Deferred.await(interrupted);
          expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
          expect((yield* Fiber.join(contender))._tag).toBe("Failure");
          yield* Deferred.succeed(releaseWrite, true);
          yield* f.send({ ...request, requestId: "late_read" });
          expect(
            (yield* Effect.exit(
              worker.openRequest({ ...command, requestId: "late" }),
            ))._tag,
          ).toBe("Failure");
          yield* Scope.close(scope, Exit.void);
          yield* worker.cleanup;
          expect(calls).toBe(1);
          expect(writes).toBe(1);
          expect(yield* Queue.size(f.writes)).toBe(0);
          expect(f.cleanups()).toBe(1);
        }).pipe(Effect.scoped),
    );
  },
);

it.effect(
  "serializes concurrent ordinary commands behind an admitted reply and releases stdin",
  () =>
    Effect.gen(function* () {
      const f = yield* operationChannelFixture;
      const writing = yield* Deferred.make<true>();
      const release = yield* Deferred.make<true>();
      let writes = 0;
      yield* f.gateWrites(
        Effect.gen(function* () {
          writes += 1;
          if (writes === 1) {
            yield* Deferred.succeed(writing, true);
            yield* Deferred.await(release);
          }
        }),
      );
      const worker = yield* acquireManagedPiWorkerSession({
        ...f.input,
        readAuthority: {
          binding,
          database: { dispatchAgentSessionShow: () => Effect.succeed(result) },
        },
      });
      yield* f.send(request);
      yield* Deferred.await(writing);
      const contender = yield* Effect.forkChild(worker.openRequest(command));
      yield* TestClock.adjust("1 millis");
      expect(writes).toBe(1);
      yield* Deferred.succeed(release, true);
      const pending = yield* Fiber.join(contender);
      expect(JSON.parse(Buffer.from(yield* f.nextWrite).toString())).toEqual({
        requestId: request.requestId,
        result,
        schemaVersion: request.schemaVersion,
      });
      expect(JSON.parse(Buffer.from(yield* f.nextWrite).toString())).toEqual(
        command,
      );
      expect(writes).toBe(2);
      yield* pending.close;
    }).pipe(Effect.scoped),
);
