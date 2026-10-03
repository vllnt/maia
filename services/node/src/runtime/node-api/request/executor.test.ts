import type { LocalNodeRequestEnvelope } from "@maiaos/protocol";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { describe, expect, it } from "vitest";

import { makeLocalNodeRequestExecutor } from "./executor.js";

const request: LocalNodeRequestEnvelope = {
  kind: "request",
  messageId: "executor_parity_request",
  payload: { method: "workspace.context.show", parameters: {} },
  protocolVersion: "maia.protocol/v1alpha1",
};

const makeFixture = Effect.gen(function* () {
  const started = yield* Deferred.make<boolean>();
  const active = yield* Ref.make(0);
  const executeRequest = makeLocalNodeRequestExecutor({
    executeControlRequest: () =>
      Ref.updateAndGet(active, (count) => count + 1).pipe(
        Effect.tap((count) =>
          count === 6 ? Deferred.succeed(started, true) : Effect.void,
        ),
        Effect.andThen(Effect.never),
        Effect.ensuring(Ref.update(active, (count) => count - 1)),
      ),
    localCredential: "executor_test_credential",
    status: () => Effect.die("Status is not requested by this fixture."),
  });
  const workers = yield* Effect.forEach(Array.from({ length: 6 }), () =>
    executeRequest(request, "executor_test_credential").pipe(Effect.forkScoped),
  );
  yield* Deferred.await(started);
  return { active, executeRequest, workers };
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
          yield* Effect.forEach([http, ipc], (fixture) =>
            fixture.executeRequest(request, "executor_test_credential").pipe(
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
              request,
              "wrong_credential",
              undefined,
              "control",
            )).rejected,
          ).toBe("authentication_failed");
          expect(
            (yield* ipc.executeRequest(
              request,
              "executor_test_credential",
              undefined,
              "control",
            )).rejected,
          ).toBe("frame_invalid");
          const shutdown: LocalNodeRequestEnvelope = {
            ...request,
            payload: { method: "node.shutdown", parameters: {} },
          };
          expect(
            (yield* ipc.executeRequest(
              shutdown,
              "executor_test_credential",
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
});
