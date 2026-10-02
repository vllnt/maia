import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  PlatformError,
  Ref,
  type Scope,
} from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, it } from "vitest";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";

import { waitForStartupPath } from "./startup-path.js";

const path = "/fixture/runtime";
const label = "fixture path creation";
const fixture = Effect.gen(function* () {
  const present = yield* Ref.make(false);
  const probes = yield* Ref.make(0);
  const inspected = yield* Deferred.make<true>();
  const filesystem = FileSystem.makeNoop({
    exists: (requested) =>
      Effect.gen(function* () {
        expect(requested).toBe(path);
        yield* Ref.update(probes, (count) => count + 1);
        yield* Deferred.succeed(inspected, true);
        return yield* Ref.get(present);
      }),
    watch: () => {
      throw new Error(
        "Startup path waits must not depend on watch notifications.",
      );
    },
  });
  const owner = yield* Effect.never.pipe(Effect.forkChild);
  const wait = waitForStartupPath(path, label, owner).pipe(
    Effect.provideService(FileSystem.FileSystem, filesystem),
  );
  return { filesystem, inspected, owner, present, probes, wait };
});

const runTest = <TError>(program: Effect.Effect<void, TError, Scope.Scope>) =>
  Effect.runPromise(
    program.pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

const expectIdle = (state: Effect.Success<typeof fixture>) =>
  Effect.gen(function* () {
    const count = yield* Ref.get(state.probes);
    yield* TestClock.adjust("1 second");
    expect(yield* Ref.get(state.probes)).toBe(count);
    expect(state.owner.pollUnsafe()).toBeUndefined();
  });

describe("startup path observation", () => {
  it("checks an existing path immediately and leaves its owner running", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        yield* Ref.set(state.present, true);
        yield* state.wait;
        expect(yield* Ref.get(state.probes)).toBe(1);
        yield* expectIdle(state);
      }),
    ));

  it("finds a later path without a filesystem notification", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        const waiting = yield* state.wait.pipe(Effect.forkChild);
        yield* Deferred.await(state.inspected);
        yield* TestClock.adjust("19 millis");
        expect(yield* Ref.get(state.probes)).toBe(1);
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* Ref.set(state.present, true);
        yield* TestClock.adjust("1 millis");
        yield* Fiber.join(waiting);
        expect(yield* Ref.get(state.probes)).toBe(2);
        yield* expectIdle(state);
      }),
    ));

  it.each(["failure", "success"] as const)(
    "reports an owner's early %s instead of a path timeout",
    (mode) =>
      runTest(
        Effect.gen(function* () {
          const state = yield* fixture;
          const release = yield* Deferred.make<true>();
          const failure = makeNodeRuntimeError(
            "path_invalid",
            "Fixture startup failed.",
          );
          const owner = yield* Deferred.await(release).pipe(
            Effect.andThen(
              mode === "failure" ? Effect.fail(failure) : Effect.void,
            ),
            Effect.forkChild,
          );
          const waiting = yield* waitForStartupPath(path, label, owner).pipe(
            Effect.provideService(FileSystem.FileSystem, state.filesystem),
            Effect.flip,
            Effect.forkChild,
          );
          yield* Deferred.await(state.inspected);
          yield* Deferred.succeed(release, true);
          const error = yield* Fiber.join(waiting);
          if (mode === "failure") expect(error).toBe(failure);
          else expect(error.message).toBe(`Node ended before ${label}.`);
          expect(yield* Ref.get(state.probes)).toBe(1);
          yield* expectIdle(state);
        }),
      ),
  );

  it("rejects an already-failed owner even when its path exists", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        yield* Ref.set(state.present, true);
        const failure = makeNodeRuntimeError(
          "path_invalid",
          "Fixture early failure.",
        );
        const owner = yield* Effect.fail(failure).pipe(Effect.forkChild);
        yield* Fiber.await(owner);
        expect(
          yield* waitForStartupPath(path, label, owner).pipe(
            Effect.provideService(FileSystem.FileSystem, state.filesystem),
            Effect.flip,
          ),
        ).toBe(failure);
        expect(yield* Ref.get(state.probes)).toBe(0);
      }),
    ));

  it("keeps one eight-second deadline while missing paths cause repeated checks", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        const waiting = yield* state.wait.pipe(Effect.flip, Effect.forkChild);
        yield* Deferred.await(state.inspected);
        yield* TestClock.adjust("7999 millis");
        expect(waiting.pollUnsafe()).toBeUndefined();
        yield* TestClock.adjust("1 millis");
        expect((yield* Fiber.join(waiting)).message).toBe(
          `${label} timed out: startup path not observed.`,
        );
        expect(yield* Ref.get(state.probes)).toBeGreaterThan(1);
        expect(yield* Ref.get(state.probes)).toBeLessThanOrEqual(401);
        yield* expectIdle(state);
      }),
    ));

  it("stops checking after waiter interruption without interrupting the Node", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        const waiting = yield* state.wait.pipe(Effect.forkChild);
        yield* Deferred.await(state.inspected);
        yield* Fiber.interrupt(waiting);
        expect(Exit.isFailure(yield* Fiber.await(waiting))).toBe(true);
        yield* expectIdle(state);
      }),
    ));

  it("preserves an access error rather than treating it as a missing path", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        const failure = new PlatformError.PlatformError(
          new PlatformError.SystemError({
            _tag: "PermissionDenied",
            method: "exists",
            module: "FileSystem",
          }),
        );
        expect(
          yield* waitForStartupPath(path, label, state.owner).pipe(
            Effect.provideService(
              FileSystem.FileSystem,
              FileSystem.makeNoop({ exists: () => Effect.fail(failure) }),
            ),
            Effect.flip,
          ),
        ).toBe(failure);
        expect(state.owner.pollUnsafe()).toBeUndefined();
      }),
    ));

  it("interrupts a stalled path check at the same deadline", () =>
    runTest(
      Effect.gen(function* () {
        const state = yield* fixture;
        const checking = yield* Deferred.make<true>();
        const released = yield* Deferred.make<true>();
        const filesystem = FileSystem.makeNoop({
          exists: () =>
            Deferred.succeed(checking, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() => Deferred.succeed(released, true)),
            ),
        });
        const waiting = yield* waitForStartupPath(
          path,
          label,
          state.owner,
        ).pipe(
          Effect.provideService(FileSystem.FileSystem, filesystem),
          Effect.flip,
          Effect.forkChild,
        );
        yield* Deferred.await(checking);
        yield* TestClock.adjust("8 seconds");
        expect((yield* Fiber.join(waiting)).message).toContain("timed out");
        expect(yield* Deferred.isDone(released)).toBe(true);
        expect(state.owner.pollUnsafe()).toBeUndefined();
      }),
    ));
});
