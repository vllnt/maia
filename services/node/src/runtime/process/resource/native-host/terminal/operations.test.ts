import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { processResourcePolicy } from "../../contract/index.js";
import {
  encodeProcessHostMessage,
  processHostMessageType,
} from "../protocol/index.js";
import {
  makeStartedTerminalConnection,
  resize,
  terminalId,
  terminalRequest,
  write,
} from "../testing/terminal-connection.js";

describe("native process-host terminal operations", () => {
  effectIt.effect(
    "acknowledges without fencing or leaking the operation permit",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 2,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          expect(yield* Fiber.join(operation)).toMatchObject({
            nativeOperationSequence: 2,
            operation: "resize",
          });
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
          expect(yield* Ref.get(fixture.closes)).toBe(0);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect(
    "preserves the next pending operation when acknowledgement resumes it synchronously",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operations = yield* resize(fixture.control).pipe(
            Effect.flatMap((first) =>
              resize(fixture.control, 3).pipe(
                Effect.map((second) => ({ first, second })),
              ),
            ),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 2,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          yield* Deferred.await(fixture.nextTerminalDispatched);
          yield* fixture.connection.acceptChunk(
            encodeProcessHostMessage(fixture.nonce, {
              body: {
                columns: 100,
                generation: 1,
                nativeOperationSequence: 3,
                operation: "resize",
                rows: 40,
                terminalId,
              },
              type: processHostMessageType.terminalAcknowledged,
            }),
          );
          expect(yield* Fiber.join(operations)).toMatchObject({
            first: { nativeOperationSequence: 2 },
            second: { nativeOperationSequence: 3 },
          });
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect(
    "does not over-credit input admission after repeated denied writes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const capacity =
            terminalRequest.streamLimits.maximumPendingInputBytes;
          expect(yield* fixture.inputAdmission.take(capacity)).toBe(capacity);
          expect(yield* Effect.result(write(fixture.control))).toMatchObject({
            _tag: "Failure",
            failure: { code: "saturated" },
          });
          expect(yield* Effect.result(write(fixture.control))).toMatchObject({
            _tag: "Failure",
            failure: { code: "saturated" },
          });
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
          expect(yield* fixture.inputAdmission.release(capacity)).toBe(
            capacity,
          );
          expect(yield* fixture.inputAdmission.takeIfAvailable(capacity)).toBe(
            true,
          );
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
        }),
      ),
  );

  effectIt.effect(
    "releases only admitted input bytes after interrupted settlement",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const capacity =
            terminalRequest.streamLimits.maximumPendingInputBytes;
          const operation = yield* write(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(
            yield* fixture.inputAdmission.takeIfAvailable(capacity - 1),
          ).toBe(true);
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(false);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(interruption);
          expect(yield* fixture.inputAdmission.takeIfAvailable(1)).toBe(true);
        }),
      ),
  );
});
