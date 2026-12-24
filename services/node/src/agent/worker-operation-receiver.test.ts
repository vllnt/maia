import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { describe, expect } from "vitest";

import { acquireManagedPiWorkerSession } from "../harness/pi-managed/index.js";
import { operationChannelFixture } from "../testing/pi-managed-operation-channel.js";

import {
  actorId,
  confirmParameters,
  fixture,
  reference,
} from "./testing/permission-fixture.js";
import { makeAgentWorkerOperationReceiver } from "./worker-operation-receiver.js";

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
const frame = JSON.stringify({
  method: "session.show",
  requestId: "read_1",
  schemaVersion: "maia.agent-worker-operation/v1",
});

describe.each(["caller", "owner"] as const)(
  "%s cancellation",
  (cancellation) => {
    it.effect(
      `interrupts pending database work on ${cancellation} cancellation and fences closed owners`,
      () =>
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          const entered = yield* Deferred.make<true>();
          const interrupted = yield* Deferred.make<true>();
          let calls = 0;
          const receiver = yield* makeAgentWorkerOperationReceiver(
            {
              dispatchAgentSessionShow: () =>
                Effect.gen(function* () {
                  calls += 1;
                  yield* Deferred.succeed(entered, true);
                  return yield* Effect.never;
                }).pipe(
                  Effect.onInterrupt(() => Deferred.succeed(interrupted, true)),
                ),
            },
            binding,
          ).pipe(Scope.provide(scope));
          const fiber = yield* Effect.forkChild(receiver.dispatch(frame));
          yield* Deferred.await(entered);
          expect((yield* Effect.exit(receiver.dispatch(frame)))._tag).toBe(
            "Failure",
          );
          expect(calls).toBe(1);
          if (cancellation === "caller") yield* Fiber.interrupt(fiber);
          yield* Scope.close(scope, Exit.succeed(true));
          yield* Deferred.await(interrupted);
          expect((yield* Fiber.await(fiber))._tag).toBe("Failure");
          expect((yield* Effect.exit(receiver.dispatch(frame)))._tag).toBe(
            "Failure",
          );
          expect(calls).toBe(1);
        }).pipe(Effect.scoped),
    );
  },
);

it.effect(
  "connects the owned process reader to durable grants and reloads scope before every reply",
  () =>
    Effect.gen(function* () {
      const f = yield* fixture;
      const channel = yield* operationChannelFixture;
      const preview = yield* f.preview();
      yield* f.operations.confirmAgentPermission({
        actorId,
        parameters: confirmParameters(preview, f.parameters),
      });
      const worker = yield* acquireManagedPiWorkerSession({
        ...channel.input,
        readAuthority: {
          binding: {
            definitionRef: reference,
            grantRevision: "1",
            sessionId: f.session.id,
            sessionRevision: f.session.revision,
            workspaceId: f.session.workspaceId,
            workspaceRevision: "2",
          },
          database: f.operations,
        },
        sessionId: f.session.id,
        workspaceId: f.session.workspaceId,
      });
      const before = yield* f.state();
      yield* channel.send({
        method: "session.show",
        requestId: "read_wire",
        schemaVersion: "maia.agent-worker-operation/v1",
      });
      const response = JSON.parse(
        Buffer.from(yield* channel.nextWrite).toString("utf8"),
      );
      expect(response.requestId).toBe("read_wire");
      expect(response.result.session.id).toBe(f.session.id);
      expect(yield* f.state()).toEqual(before);
      yield* Effect.sync(() =>
        f.db
          .prepare(
            "UPDATE workspaces SET revision = revision + 1 WHERE workspace_id = ?",
          )
          .run(f.session.workspaceId),
      );
      yield* channel.send({
        method: "session.show",
        requestId: "read_stale",
        schemaVersion: "maia.agent-worker-operation/v1",
      });
      expect((yield* Effect.exit(worker.failure))._tag).toBe("Failure");
    }).pipe(Effect.scoped),
);
