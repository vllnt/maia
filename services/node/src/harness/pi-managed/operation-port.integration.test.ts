import { it } from "@effect/vitest";
import {
  makeWorkerInputFramer,
  makeWorkerOperationChannel,
  workerLineOutputLayer,
} from "@maiaos/agent/managed-worker/operation-channel";
import { Deferred, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { describe, expect } from "vitest";

import { operationChannelFixture } from "./operation-channel.test-support.js";
import { operationPortDatabase } from "./operation-port.test-support.js";
import { acquireManagedPiWorkerSession } from "./session-launch.js";

const connect = (database: Effect.Success<typeof operationPortDatabase>) =>
  Effect.gen(function* () {
    const transport = yield* operationChannelFixture;
    const sent = yield* Queue.bounded<string>(4);
    const agent = yield* makeWorkerOperationChannel.pipe(
      Effect.provide(
        workerLineOutputLayer((line) =>
          transport
            .sendBytes(Buffer.from(line))
            .pipe(Effect.andThen(Queue.offer(sent, line)), Effect.asVoid),
        ),
      ),
    );
    const worker = yield* acquireManagedPiWorkerSession({
      ...transport.input,
      readAuthority: {
        binding: database.binding,
        database: database.operations,
      },
      sessionId: database.binding.sessionId,
      workspaceId: database.binding.workspaceId,
    });
    // Model transport disconnect notification without running a worker or provider.
    yield* Effect.forkScoped(
      Effect.exit(worker.failure).pipe(Effect.andThen(agent.close)),
    );
    const framer = makeWorkerInputFramer();
    const reply = Effect.gen(function* () {
      const bytes = yield* transport.nextWrite;
      const lines = yield* Effect.sync(() => framer.push(bytes));
      expect(lines).toHaveLength(1);
      return lines[0] ?? "";
    });
    return { agent, reply, sent: Queue.take(sent), transport, worker };
  });

it.effect(
  "uses the built transport export for a grant-authorized opaque correlated reply",
  () =>
    Effect.gen(function* () {
      expect(
        import.meta.resolve("@maiaos/agent/managed-worker/operation-channel"),
      ).toContain("/dist/managed-worker/operation-channel.js");
      const db = yield* operationPortDatabase;
      yield* db.grant;
      const c = yield* connect(db);
      const before = yield* db.state;
      const pending = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      const request = JSON.parse(yield* c.sent);
      expect(request).toEqual({
        method: "session.show",
        requestId: "operation-1",
        schemaVersion: "maia.agent-worker-operation/v1",
      });
      const reply = yield* c.reply;
      expect(JSON.parse(reply).requestId).toBe(request.requestId);
      expect(yield* c.agent.accept(reply)).toBe(true);
      expect(yield* Fiber.join(pending)).toEqual(yield* db.projection);
      expect(yield* db.state).toEqual(before);
    }).pipe(Effect.scoped),
);

describe.each([
  ["forged target", { method: "session.show", sessionId: "other" }],
  ["forged actor", { actorId: "actor_other", method: "session.show" }],
  ["unsupported method", { method: "session.list" }],
  ["malformed method", { method: 7 }],
  ["absent grant", { method: "session.show" }],
  ["stale session", { method: "session.show" }],
  ["stale workspace", { method: "session.show" }],
] as const)("%s", (scenario, body) => {
  it.effect(
    "fails through the acquisition decoder/receiver without reply or storage mutation",
    () =>
      Effect.gen(function* () {
        const db = yield* operationPortDatabase;
        if (scenario !== "absent grant") yield* db.grant;
        const c = yield* connect(db);
        if (scenario === "stale session") yield* db.stale("sessions");
        if (scenario === "stale workspace") yield* db.stale("workspaces");
        const before = yield* db.state;
        const pending = yield* Effect.forkChild(c.agent.request(body));
        yield* c.sent;
        expect((yield* Effect.exit(c.worker.failure))._tag).toBe("Failure");
        expect((yield* Fiber.await(pending))._tag).toBe("Failure");
        expect(yield* Queue.size(c.transport.writes)).toBe(0);
        expect(yield* db.state).toEqual(before);
        expect(
          (yield* c.agent.request({ method: "session.show" }).pipe(Effect.flip))
            .code,
        ).toBe("closed");
      }).pipe(Effect.scoped),
  );
});

it.effect(
  "caller cancellation releases Agent correlation; a real late reply cannot settle its successor",
  () =>
    Effect.gen(function* () {
      const db = yield* operationPortDatabase;
      yield* db.grant;
      const c = yield* connect(db);
      const first = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      yield* c.sent;
      const late = yield* c.reply;
      yield* Fiber.interrupt(first);
      const second = yield* Effect.forkChild(
        c.agent.request({ method: "session.show" }),
      );
      const sent = JSON.parse(yield* c.sent);
      expect(sent.requestId).toBe("operation-2");
      yield* c.agent.accept(late);
      expect(second.pollUnsafe()).toBeUndefined();
      const reply = yield* c.reply;
      expect(JSON.parse(reply).requestId).toBe(sent.requestId);
      yield* c.agent.accept(reply);
      expect(yield* Fiber.join(second)).toEqual(yield* db.projection);
    }).pipe(Effect.scoped),
);

describe.each(["EOF", "owner"] as const)("%s closure", (boundary) => {
  it.effect(
    "settles the Agent request, fences the port, and cleans the Node owner once",
    () =>
      Effect.gen(function* () {
        const db = yield* operationPortDatabase;
        yield* db.grant;
        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
        const c = yield* connect(db).pipe(Scope.provide(scope));
        const entered = yield* Deferred.make<true>();
        const interrupted = yield* Deferred.make<true>();
        if (boundary === "owner")
          yield* c.transport.gateWrites(
            Deferred.succeed(entered, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
            ),
          );
        const pending = yield* Effect.forkChild(
          c.agent.request({ method: "session.show" }),
        );
        if (boundary === "EOF") {
          // Withhold the written reply: disconnect must settle correlation.
          yield* c.reply;
          yield* c.transport.endOutput;
        } else {
          yield* Deferred.await(entered);
          yield* Scope.close(scope, Exit.void);
          yield* Deferred.await(interrupted);
        }
        expect((yield* Fiber.await(pending))._tag).toBe("Failure");
        expect(
          (yield* c.agent.request({ method: "session.show" }).pipe(Effect.flip))
            .code,
        ).toBe("closed");
        expect(yield* c.transport.hasExited).toBe(false);
        expect(yield* Queue.size(c.transport.writes)).toBe(0);
        yield* Scope.close(scope, Exit.void);
        expect(c.transport.cleanups()).toBe(1);
      }).pipe(Effect.scoped),
  );
});
