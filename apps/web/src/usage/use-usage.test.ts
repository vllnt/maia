import { Deferred, Effect, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { afterAll, describe, expect, it } from "vitest";

import { makeResource } from "../host";

import { USAGE_EVERY } from "./use-usage";

const runtime = ManagedRuntime.make(TestClock.layer());

afterAll(async () => {
  await runtime.dispose();
});

describe("the usage schedule", () => {
  it("reads every minute after each answer, on the Effect clock", async () => {
    expect(USAGE_EVERY).toBe("60 seconds");
    let reads = 0;
    const second = Deferred.makeUnsafe<string>();
    const resource = makeResource(
      runtime,
      Effect.sync(() => {
        reads += 1;
        if (reads === 2) Deferred.doneUnsafe(second, Effect.succeed("again"));
        return reads;
      }),
      { every: USAGE_EVERY, onDefect: "offline" },
    );
    const first = Deferred.makeUnsafe<string>();
    const unsubscribe = resource.subscribe(() => {
      if (resource.current().status === "ready")
        Deferred.doneUnsafe(first, Effect.succeed("read"));
    });
    await Effect.runPromise(Deferred.await(first));
    expect(reads).toBe(1);
    await runtime.runPromise(TestClock.adjust("59 seconds"));
    expect(reads).toBe(1);
    await runtime.runPromise(TestClock.adjust("1 second"));
    await Effect.runPromise(Deferred.await(second));
    expect(reads).toBe(2);
    unsubscribe();
  });
});
