import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { operationChannelFixture } from "./operation-channel.test-support.js";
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
