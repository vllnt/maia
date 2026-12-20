import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, FiberSet, Ref, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { processResourcePolicy } from "../../contract/index.js";
import { cleanupNow } from "../testing/darwin-connection.js";
import {
  makeStartedTerminalConnection,
  resize,
} from "../testing/terminal-connection.js";

describe("native process-host terminal fence", () => {
  effectIt.effect(
    "settles one supervised fence when interruption originates inside onInterrupt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            false,
          );
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect({
            aborts: yield* Ref.get(fixture.aborts),
            permitAvailable:
              yield* fixture.terminalAdmission.takeIfAvailable(1),
          }).toEqual({ aborts: 0, permitAvailable: false });
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(interruption);
          const later = yield* Effect.result(resize(fixture.control, 3));
          const permitReleased =
            yield* fixture.terminalAdmission.takeIfAvailable(1);
          return {
            aborts: yield* Ref.get(fixture.aborts),
            closes: yield* Ref.get(fixture.closes),
            later,
            permitReleased,
          };
        }),
      ).pipe(
        Effect.tap((result) =>
          Effect.sync(() => {
            expect(result.aborts).toBe(1);
            expect(result.closes).toBe(1);
            expect(result.permitReleased).toBe(true);
            expect(result.later).toMatchObject({
              _tag: "Failure",
              failure: { code: "outcome_unknown", retryable: false },
            });
          }),
        ),
      ),
  );

  effectIt.effect(
    "settles once when the acknowledgement deadline and caller interruption overlap",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          const overlap = yield* Effect.all(
            [
              TestClock.adjust(
                processResourcePolicy.terminalAcknowledgementDeadline,
              ),
              Fiber.interrupt(operation),
            ],
            { concurrency: "unbounded", discard: true },
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(overlap);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
        }),
      ),
  );

  effectIt.effect(
    "settles fail-closed when the supervising FiberSet is already closed",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fiberScope = yield* Scope.make();
          const fibers = yield* FiberSet.make().pipe(Scope.provide(fiberScope));
          const fixture = yield* makeStartedTerminalConnection(fibers);
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          expect(yield* Ref.get(fixture.writes)).toHaveLength(3);
          yield* Scope.close(fiberScope, Exit.succeed(true));
          yield* Fiber.interrupt(operation);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(0);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
          expect(
            yield* Effect.result(resize(fixture.control, 3)),
          ).toMatchObject({
            _tag: "Failure",
            failure: { code: "outcome_unknown", retryable: false },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles fail-closed when the supervising FiberSet interrupts an active fence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fibers = yield* FiberSet.make();
          const fixture = yield* makeStartedTerminalConnection(fibers);
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          const interruption = yield* Fiber.interrupt(operation).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
          yield* FiberSet.clear(fibers);
          yield* Fiber.join(interruption);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
          expect(
            yield* Effect.result(resize(fixture.control, 3)),
          ).toMatchObject({
            _tag: "Failure",
            failure: { code: "outcome_unknown", retryable: false },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles one fence when connection scope cleanup overlaps an operation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const operation = yield* resize(fixture.control).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.terminalDispatched);
          const cleanup = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            false,
          );
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(cleanup);
          expect(yield* Effect.result(Fiber.join(operation))).toMatchObject({
            _tag: "Failure",
          });
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* fixture.terminalAdmission.takeIfAvailable(1)).toBe(
            true,
          );
        }),
      ),
  );

  effectIt.effect(
    "leaves a kept helper running when the scope closes, without waiting for cleanup",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kept = yield* Ref.make(0);
          const fixture = yield* makeStartedTerminalConnection(undefined, {
            keep: Ref.update(kept, (count) => count + 1),
            lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
          });
          const handle = fixture.connection.lease;
          if (handle === undefined) return yield* Effect.die("missing lease");
          yield* handle.keep;
          yield* fixture.connection.scopeCleanup;
          expect(yield* Ref.get(kept)).toBe(1);
          expect(yield* Ref.get(fixture.closes)).toBe(1);
          expect(yield* Ref.get(fixture.aborts)).toBe(0);
        }),
      ),
  );

  effectIt.effect(
    "still aborts a helper whose lease was never kept when the scope closes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const kept = yield* Ref.make(0);
          const fixture = yield* makeStartedTerminalConnection(undefined, {
            keep: Ref.update(kept, (count) => count + 1),
            lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
          });
          const cleanup = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.await(fixture.closed);
          yield* TestClock.adjust(
            processResourcePolicy.terminalCloseAcknowledgementDeadline,
          );
          yield* Fiber.join(cleanup);
          expect(yield* Ref.get(kept)).toBe(0);
          expect(yield* Ref.get(fixture.aborts)).toBe(1);
        }),
      ),
  );

  effectIt.effect(
    "lets a Terminal's fence close its input before a stop that got no proof aborts the helper",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          // An adopted Terminal's input close sends the helper its fallback
          // stop; aborting first would detach it before the stop arrives.
          const fixture = yield* makeStartedTerminalConnection();
          const stopping = yield* Effect.result(
            fixture.connection.terminate,
          ).pipe(Effect.forkChild({ startImmediately: true }));
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(stopping);
          expect({
            cleanup: yield* cleanupNow(fixture),
            transport: yield* Ref.get(fixture.transportEvents),
          }).toEqual({ cleanup: "Failure", transport: ["close", "abort"] });
        }),
      ),
  );
});
