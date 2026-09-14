import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import { describe, expect } from "vitest";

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
