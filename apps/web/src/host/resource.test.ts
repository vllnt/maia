import { Deferred, Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, describe, expect, it, vi } from "vitest";

import { type Loaded, LOADING, makeResource, type Resource } from "./resource";

const runtime = ManagedRuntime.make(Layer.empty);

afterAll(async () => {
  await runtime.dispose();
});

/** Two components never share one listener function, so each call makes a new one. */
const listener = (): (() => void) => vi.fn();

/** Stays subscribed, and resolves with the first state after `loading`. */
const watch = <TValue, TFault>(resource: Resource<TValue, TFault>) => {
  const first = Deferred.makeUnsafe<Loaded<TValue, TFault>>();
  const unsubscribe = resource.subscribe(() => {
    const now = resource.current();
    if (now.status !== "loading")
      Deferred.doneUnsafe(first, Effect.succeed(now));
  });
  return { first: Effect.runPromise(Deferred.await(first)), unsubscribe };
};

describe("a resource", () => {
  it("is loading until its program answers, then ready with the value", async () => {
    const resource = makeResource(runtime, Effect.succeed("answer"), "offline");
    expect(resource.current()).toBe(LOADING);
    const { first, unsubscribe } = watch(resource);
    expect(await first).toStrictEqual({ status: "ready", value: "answer" });
    unsubscribe();
  });

  it("fails with the fault of its program", async () => {
    const resource = makeResource(runtime, Effect.fail("denied"), "offline");
    const { first, unsubscribe } = watch(resource);
    expect(await first).toStrictEqual({ fault: "denied", status: "failed" });
    unsubscribe();
  });

  it("fails with the defect fault when its program dies, so no page waits on a dead read", async () => {
    const resource = makeResource(
      runtime,
      Effect.die(new Error("a bug")),
      "offline",
    );
    const { first, unsubscribe } = watch(resource);
    expect(await first).toStrictEqual({ fault: "offline", status: "failed" });
    unsubscribe();
  });

  it("starts once for many listeners and interrupts the program when the last one leaves", async () => {
    const started = Deferred.makeUnsafe<string>();
    const interrupted = Deferred.makeUnsafe<string>();
    const program = Effect.gen(function* () {
      yield* Deferred.succeed(started, "started");
      return yield* Effect.never;
    }).pipe(
      Effect.onInterrupt(() => Deferred.succeed(interrupted, "interrupted")),
      Effect.as("never"),
    );
    const resource = makeResource(runtime, program, "offline");
    const first = resource.subscribe(listener());
    const second = resource.subscribe(listener());
    await Effect.runPromise(Deferred.await(started));
    first();
    expect(Deferred.isDoneUnsafe(interrupted)).toBe(false);
    second();
    await Effect.runPromise(Deferred.await(interrupted));
    expect(resource.current()).toBe(LOADING);
  });

  it("reads again for a listener that comes after the last one left", async () => {
    const resource = makeResource(runtime, Effect.succeed("again"), "offline");
    const one = watch(resource);
    await one.first;
    one.unsubscribe();
    expect(resource.current()).toBe(LOADING);
    const two = watch(resource);
    expect(await two.first).toStrictEqual({ status: "ready", value: "again" });
    two.unsubscribe();
  });
});
