import { it as effectIt } from "@effect/vitest";
import { Deferred, Effect, Fiber, Option, Ref, Stream } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { processResourcePolicy } from "../../contract/index.js";
import { processHostMessageType } from "../protocol/index.js";
import {
  cleanupNow,
  type DarwinConnectionOptions,
  expectFenced,
  frame,
  knownDescendantsAbsent,
  makeStartedDarwinConnection,
  manualStop,
  scopeClose,
  settledClean,
  stopThenAnswer,
  terminalFrame,
} from "../testing/darwin-connection.js";
import { makeStartedTerminalConnection } from "../testing/terminal-connection.js";

import type { NativeProcessHostConnection } from "./connection.js";

describe("native process-host connection lease", () => {
  effectIt.effect("has no lease handle until the helper holds a lease", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const plain = yield* makeStartedTerminalConnection();
        expect(plain.connection.lease).toBeUndefined();
        const leased = yield* makeStartedTerminalConnection(undefined, {
          keep: Effect.void,
          lease: { milliseconds: 60_000, token: Buffer.alloc(32, 1) },
        });
        expect(leased.connection.lease?.nonce).toEqual(leased.nonce);
      }),
    ),
  );
});

/** What a process manager does: it wakes on the exit and the cleanup, then closes the scope that runs the reader. */
const stopReaderOnExit = (
  connection: NativeProcessHostConnection,
  reader: Fiber.Fiber<void>,
): Effect.Effect<void> =>
  Effect.result(connection.exit).pipe(
    Effect.andThen(Effect.result(connection.cleanup)),
    Effect.andThen(Fiber.interrupt(reader)),
    Effect.asVoid,
  );

describe("native process-host connection whose helper vanished", () => {
  effectIt.live(
    "fails its output even when the holder that wakes on the exit stops the reader at once",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedTerminalConnection();
          const { connection, helperGone } = fixture;
          const reader = yield* Effect.forkChild(connection.runReader);
          const holder = yield* stopReaderOnExit(connection, reader).pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Deferred.succeed(helperGone, true);
          yield* Fiber.join(holder);
          const output = yield* Stream.runDrain(connection.standardOutput).pipe(
            Effect.flip,
            Effect.timeoutOption("2 seconds"),
          );

          expect(Option.map(output, (error) => error.code)).toEqual(
            Option.some("frame_invalid"),
          );
          expect(yield* connection.exit).toEqual({
            reason: "host_protocol_failed",
            state: "failed",
          });
        }),
      ),
  );
});

describe("native process-host scope cleanup of a Darwin known-descendant tree", () => {
  effectIt.effect.each([
    { afterMilliseconds: 1500, name: "the scope closes", stop: scopeClose },
    { afterMilliseconds: 2500, name: "the scope closes", stop: scopeClose },
    { afterMilliseconds: 2500, name: "a manual stop", stop: manualStop },
  ])(
    "settles clean, keeping admission until the proof, when $name and the proof comes at $afterMilliseconds ms",
    ({ afterMilliseconds, stop }) =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(
            yield* stopThenAnswer(
              stop,
              afterMilliseconds,
              knownDescendantsAbsent,
            ),
          ).toMatchObject(settledClean);
        }),
      ),
  );

  effectIt.effect.each([
    {
      afterMilliseconds: 2500,
      name: "the helper kept the tree but proves nothing",
      reply: { kind: "contained", proof: "cleanup_unknown" } as const,
    },
    {
      afterMilliseconds: 2500,
      name: "the helper reports lost containment",
      reply: { kind: "containment_lost", proof: "cleanup_unknown" } as const,
    },
    {
      afterMilliseconds: 0,
      name: "no proof ever comes",
      reply: { kind: "silent" } as const,
    },
    {
      afterMilliseconds:
        processResourcePolicy.hostCleanupWaitMilliseconds + 100,
      name: "the proof comes after the wait",
      reply: knownDescendantsAbsent,
    },
    {
      afterMilliseconds: 1000,
      name: "the helper is lost before a proof",
      reply: { kind: "helper_lost" } as const,
    },
  ])("fences the tree when $name", ({ afterMilliseconds, reply }) =>
    Effect.scoped(
      Effect.gen(function* () {
        expectFenced(
          yield* stopThenAnswer(scopeClose, afterMilliseconds, reply),
        );
      }),
    ),
  );

  effectIt.effect("aborts a silent helper once the wait ends, not before", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeStartedDarwinConnection();
        const stopping = yield* fixture.connection.scopeCleanup.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* Deferred.await(fixture.closed);
        yield* TestClock.adjust(
          processResourcePolicy.hostCleanupWaitMilliseconds - 1,
        );
        expect(yield* Ref.get(fixture.aborts)).toBe(0);
        yield* TestClock.adjust(1);
        yield* Fiber.join(stopping);
        expect(yield* Ref.get(fixture.aborts)).toBeGreaterThan(0);
      }),
    ),
  );

  effectIt.effect(
    "ends a stop that a shorter outer deadline interrupts within the one wait",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection();
          const finished = yield* Deferred.make<true>();
          // A caller's own 2 s deadline around a stop whose scope then
          // closes, uninterruptibly, as the process adapter closes it.
          const stopping = yield* fixture.connection.terminate.pipe(
            Effect.onExit(() => fixture.connection.scopeCleanup),
            Effect.timeoutOption(2000),
            Effect.andThen(Deferred.succeed(finished, true)),
            Effect.forkChild({ startImmediately: true }),
          );
          const observe = Effect.all({
            aborts: Ref.get(fixture.aborts),
            finished: Deferred.isDone(finished),
          });
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds - 1,
          );
          const beforeWaitEnds = yield* observe;
          yield* TestClock.adjust(1);
          const whenWaitEnds = yield* observe;
          // A second, fresh wait would end here instead.
          yield* TestClock.adjust(2000);
          yield* Fiber.join(stopping);
          // The baseline: a plain scope close of a silent helper.
          const plain = yield* makeStartedDarwinConnection();
          const closing = yield* plain.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          const plainCloseAborts = yield* Ref.get(plain.aborts);
          expect(plainCloseAborts).toBeGreaterThan(0);
          expect({
            beforeWaitEnds,
            cleanup: (yield* Effect.result(fixture.connection.cleanup))._tag,
            releases: yield* Ref.get(fixture.releases),
            whenWaitEnds,
          }).toEqual({
            beforeWaitEnds: { aborts: 0, finished: false },
            cleanup: "Failure",
            releases: 0,
            // The interrupted stop aborts the helper no more than a plain
            // scope close does.
            whenWaitEnds: { aborts: plainCloseAborts, finished: true },
          });
        }),
      ),
  );

  effectIt.effect(
    "settles a silent helper's outcomes when the wait ends, though its output ends only after the reader is gone",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection({
            outputEndsOnAbort: false,
          });
          const settled = yield* Deferred.make<true>();
          yield* Effect.all([
            fixture.connection.exit,
            Effect.result(fixture.connection.cleanup),
          ]).pipe(
            Effect.andThen(Deferred.succeed(settled, true)),
            Effect.forkChild({ startImmediately: true }),
          );
          // As the process adapter closes the scope: the scope close, then
          // the reader's interruption.
          const closing = yield* fixture.connection.scopeCleanup.pipe(
            Effect.andThen(Fiber.interrupt(fixture.reader)),
            Effect.forkChild({ startImmediately: true }),
          );
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          yield* Effect.yieldNow;
          expect({
            cleanup: yield* cleanupNow(fixture),
            releases: yield* Ref.get(fixture.releases),
            settled: yield* Deferred.isDone(settled),
          }).toEqual({ cleanup: "Failure", releases: 0, settled: true });
        }),
      ),
  );

  effectIt.effect(
    "keeps a tree fenced when a clean proof arrives after the wait ended",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* makeStartedDarwinConnection({
            outputEndsOnAbort: false,
          });
          const closing = yield* fixture.connection.scopeCleanup.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          yield* Effect.yieldNow;
          yield* terminalFrame(fixture, { kind: "silent" });
          yield* TestClock.adjust(
            processResourcePolicy.hostCleanupWaitMilliseconds,
          );
          yield* Fiber.join(closing);
          yield* Effect.ignore(
            frame(fixture, {
              body: "cooperative_known_descendants_absent",
              type: processHostMessageType.cleanup,
            }),
          );
          expect({
            cleanup: yield* cleanupNow(fixture),
            releases: yield* Ref.get(fixture.releases),
          }).toEqual({ cleanup: "Failure", releases: 0 });
        }),
      ),
  );

  const blockedClose: DarwinConnectionOptions = {
    blockCloseInput: true,
    outputEndsOnAbort: false,
  };
  effectIt.effect.each([
    {
      end: scopeClose,
      name: "scope close whose frames never leave",
      options: { blockWritesAfterStart: true },
    },
    {
      end: scopeClose,
      name: "scope close whose input never closes",
      options: blockedClose,
    },
    {
      end: manualStop,
      name: "manual stop whose input never closes",
      options: blockedClose,
    },
  ])("ends a $name within the one wait", ({ end, options }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeStartedDarwinConnection(options);
        const finished = yield* Deferred.make<true>();
        yield* end(fixture.connection).pipe(
          Effect.andThen(Deferred.succeed(finished, true)),
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust(
          processResourcePolicy.hostCleanupWaitMilliseconds,
        );
        yield* Effect.yieldNow;
        expect({
          aborted: (yield* Ref.get(fixture.aborts)) > 0,
          cleanup: yield* cleanupNow(fixture),
          finished: yield* Deferred.isDone(finished),
          releases: yield* Ref.get(fixture.releases),
        }).toEqual({
          aborted: true,
          cleanup: "Failure",
          finished: true,
          releases: 0,
        });
      }),
    ),
  );
});
