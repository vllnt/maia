import { it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Ref } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";

import { DesktopParent, withDesktopParent } from "./desktop-parent.js";

it.effect("drains the owned scope on EOF and cancels its forced exit", () =>
  Effect.gen(function* () {
    const closed = yield* Deferred.make<true>();
    const acquired = yield* Deferred.make<true>();
    const drained = yield* Ref.make(false);
    const forced = yield* Ref.make(false);
    const node = Effect.acquireRelease(Deferred.succeed(acquired, true), () =>
      Ref.set(drained, true),
    ).pipe(Effect.andThen(Effect.never), Effect.scoped);
    const owner = yield* withDesktopParent(node).pipe(
      Effect.provideService(DesktopParent, {
        closed: Deferred.await(closed).pipe(Effect.asVoid),
        forceExit: Ref.set(forced, true),
      }),
      Effect.forkChild,
    );
    yield* Deferred.await(acquired);
    yield* Deferred.succeed(closed, true);
    expect(Exit.hasInterrupts(yield* Fiber.await(owner))).toBe(true);
    expect(yield* Ref.get(drained)).toBe(true);
    yield* TestClock.adjust("11 seconds");
    expect(yield* Ref.get(forced)).toBe(false);
  }),
);

it.effect("bounds a stuck drain to ten seconds after EOF", () =>
  Effect.gen(function* () {
    const closed = yield* Deferred.make<true>();
    const acquired = yield* Deferred.make<true>();
    const draining = yield* Deferred.make<true>();
    const release = yield* Deferred.make<true>();
    const forced = yield* Ref.make(false);
    const node = Effect.acquireRelease(Deferred.succeed(acquired, true), () =>
      Deferred.succeed(draining, true).pipe(
        Effect.andThen(Deferred.await(release)),
      ),
    ).pipe(Effect.andThen(Effect.never), Effect.scoped);
    const owner = yield* withDesktopParent(node).pipe(
      Effect.provideService(DesktopParent, {
        closed: Deferred.await(closed).pipe(Effect.asVoid),
        forceExit: Ref.set(forced, true),
      }),
      Effect.forkChild,
    );
    yield* Deferred.await(acquired);
    yield* Deferred.succeed(closed, true);
    yield* Deferred.await(draining);
    yield* TestClock.adjust("9 seconds");
    expect(yield* Ref.get(forced)).toBe(false);
    yield* TestClock.adjust("1 second");
    expect(yield* Ref.get(forced)).toBe(true);
    yield* Deferred.succeed(release, true);
    yield* Fiber.await(owner);
  }),
);

it.effect("preserves a Node's own exit and cancels its pipe observer", () =>
  Effect.gen(function* () {
    const forced = yield* Ref.make(false);
    const result = yield* withDesktopParent(Effect.succeed(42)).pipe(
      Effect.provideService(DesktopParent, {
        closed: Effect.never,
        forceExit: Ref.set(forced, true),
      }),
    );
    expect(result).toBe(42);
    yield* TestClock.adjust("11 seconds");
    expect(yield* Ref.get(forced)).toBe(false);
  }),
);
