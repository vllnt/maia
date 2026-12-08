import { Deferred, Effect, Fiber, Layer, ManagedRuntime, Stream } from "effect";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import {
  type Loaded,
  LOADING,
  makeResource,
  type Resource,
  stepOf,
} from "./resource";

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

/** Reads again after a Node that did not answer, and after nothing else. */
const offlineRetried = (fault: string) => fault === "offline";

/**
 * The state after a read that answers 1, then fails with `fault` on its
 * refresh, with `retried` naming the failures worth reading again.
 */
const afterOneRefresh = async (
  fault: string,
  retried: (fault: string) => boolean,
) => {
  let reads = 0;
  const program = Effect.suspend(() => {
    reads += 1;
    return reads === 1 ? Effect.succeed(reads) : Effect.fail(fault);
  });
  const resource = makeResource(runtime, program, {
    onDefect: "offline",
    retried,
  });
  const after = Deferred.makeUnsafe<Loaded<number, string>>();
  const unsubscribe = resource.subscribe(() => {
    const now = resource.current();
    if (now.status === "ready" && now.refreshFault === undefined)
      resource.refresh();
    else Deferred.doneUnsafe(after, Effect.succeed(now));
  });
  const state = await Effect.runPromise(Deferred.await(after));
  unsubscribe();
  return state;
};

describe("a resource", () => {
  it("is loading until its program answers, then ready with the value", async () => {
    const resource = makeResource(runtime, Effect.succeed("answer"), {
      onDefect: "offline",
    });
    expect(resource.current()).toBe(LOADING);
    const { first, unsubscribe } = watch(resource);
    expect(await first).toStrictEqual({ status: "ready", value: "answer" });
    unsubscribe();
  });

  it("fails with the fault of its program", async () => {
    const resource = makeResource(runtime, Effect.fail("denied"), {
      onDefect: "offline",
    });
    const { first, unsubscribe } = watch(resource);
    expect(await first).toStrictEqual({ fault: "denied", status: "failed" });
    unsubscribe();
  });

  it("fails with the defect fault when its program dies, so no page waits on a dead read", async () => {
    const resource = makeResource(runtime, Effect.die(new Error("a bug")), {
      onDefect: "offline",
    });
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
    const resource = makeResource(runtime, program, { onDefect: "offline" });
    const first = resource.subscribe(listener());
    const second = resource.subscribe(listener());
    await Effect.runPromise(Deferred.await(started));
    first();
    expect(Deferred.isDoneUnsafe(interrupted)).toBe(false);
    second();
    await Effect.runPromise(Deferred.await(interrupted));
    expect(resource.current()).toBe(LOADING);
  });

  it("reads again after each answer when it has an interval, and keeps the last value when a refresh fails", async () => {
    let reads = 0;
    const program = Effect.suspend(() => {
      reads += 1;
      return reads === 2
        ? Effect.fail("offline" as const)
        : Effect.succeed(reads);
    });
    const resource = makeResource(runtime, program, {
      every: "5 millis",
      onDefect: "offline",
    });
    const seen: number[] = [];
    const faults: (string | undefined)[] = [];
    const done = Deferred.makeUnsafe<string>();
    const unsubscribe = resource.subscribe(() => {
      const now = resource.current();
      if (now.status === "ready") {
        seen.push(now.value);
        faults.push(now.refreshFault);
      }
      if (now.status === "failed")
        Deferred.doneUnsafe(done, Effect.die("blanked"));
      if (seen.includes(3)) Deferred.doneUnsafe(done, Effect.succeed("done"));
    });
    await Effect.runPromise(Deferred.await(done));
    unsubscribe();
    // Read 2 failed, and the page kept read 1's value until read 3 answered.
    expect(seen).toStrictEqual([1, 1, 3]);
    // The kept value names the failed read's fault, and read 3's answer clears it.
    expect(faults).toStrictEqual([undefined, "offline", undefined]);
    const stopped = reads;
    await Effect.runPromise(Effect.sleep("30 millis"));
    expect(reads).toBe(stopped);
  });

  it("drops the value when a refresh fails for a fault `retried` does not name, and keeps it for one it names", async () => {
    expect(await afterOneRefresh("denied", offlineRetried)).toStrictEqual({
      fault: "denied",
      status: "failed",
    });
    expect(await afterOneRefresh("offline", offlineRetried)).toStrictEqual({
      refreshFault: "offline",
      status: "ready",
      value: 1,
    });
  });

  it("reads again at once when asked, and does nothing while nobody follows", async () => {
    let reads = 0;
    const program = Effect.sync(() => {
      reads += 1;
      return reads;
    });
    const resource = makeResource(runtime, program, { onDefect: "offline" });
    resource.refresh();
    expect(reads).toBe(0);
    const seen: number[] = [];
    const reachedTwo = Deferred.makeUnsafe<string>();
    const unsubscribe = resource.subscribe(() => {
      const now = resource.current();
      if (now.status === "ready") seen.push(now.value);
      if (seen.includes(2))
        Deferred.doneUnsafe(reachedTwo, Effect.succeed("done"));
    });
    await Effect.runPromise(Effect.sleep("10 millis"));
    resource.refresh();
    await Effect.runPromise(Deferred.await(reachedTwo));
    unsubscribe();
    expect(seen).toStrictEqual([1, 2]);
    resource.refresh();
    await Effect.runPromise(Effect.sleep("10 millis"));
    expect(reads).toBe(2);
  });

  it("reads again for a listener that comes after the last one left", async () => {
    const resource = makeResource(runtime, Effect.succeed("again"), {
      onDefect: "offline",
    });
    const one = watch(resource);
    await one.first;
    one.unsubscribe();
    expect(resource.current()).toBe(LOADING);
    const two = watch(resource);
    expect(await two.first).toStrictEqual({ status: "ready", value: "again" });
    two.unsubscribe();
  });

  it("also reads again at each event of its wake stream, without waiting for the interval, and stops listening with the last listener", async () => {
    const listeners = new Set<(event: unknown) => void>();
    const listening = Deferred.makeUnsafe<string>();
    const left = Deferred.makeUnsafe<string>();
    const target: Stream.EventListener = {
      addEventListener: (_type, listener) => {
        listeners.add(listener);
        Deferred.doneUnsafe(listening, Effect.succeed("listening"));
      },
      removeEventListener: (_type, listener) => {
        listeners.delete(listener);
        Deferred.doneUnsafe(left, Effect.succeed("left"));
      },
    };
    let reads = 0;
    const resource = makeResource(
      runtime,
      Effect.sync(() => {
        reads += 1;
        return reads;
      }),
      {
        every: "1 hour",
        onDefect: "offline",
        wake: Stream.fromEventListener(target, "focus"),
      },
    );
    const seen: number[] = [];
    const reachedTwo = Deferred.makeUnsafe<string>();
    const unsubscribe = resource.subscribe(() => {
      const now = resource.current();
      if (now.status === "ready") seen.push(now.value);
      if (seen.includes(2))
        Deferred.doneUnsafe(reachedTwo, Effect.succeed("done"));
    });
    await Effect.runPromise(Deferred.await(listening));
    listeners.forEach((listener) => {
      listener({});
    });
    await Effect.runPromise(Deferred.await(reachedTwo));
    expect(seen.at(-1)).toBe(2);
    unsubscribe();
    await Effect.runPromise(Deferred.await(left));
    expect(listeners.size).toBe(0);
  });
});

describe("a repeating resource on a hidden page", () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "hidden" });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads once at once, then waits until the page shows to read again", async () => {
    page.visibilityState = "hidden";
    vi.stubGlobal("document", page);
    let reads = 0;
    const resource = makeResource(
      runtime,
      Effect.sync(() => {
        reads += 1;
        return reads;
      }),
      { every: "5 millis", onDefect: "offline" },
    );
    const { first, unsubscribe } = watch(resource);
    await expect(first).resolves.toStrictEqual({ status: "ready", value: 1 });
    await Effect.runPromise(Effect.sleep("30 millis"));
    expect(reads).toBe(1);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => {
      expect(reads).toBeGreaterThan(1);
    });
    unsubscribe();
  });
});

describe("passes of one read that overlap", () => {
  it("never let an earlier pass that answers last put back the older value", async () => {
    const slowStarted = Deferred.makeUnsafe<true>();
    const release = Deferred.makeUnsafe<true>();
    let passes = 0;
    // The first pass read the Node before a change and answers late; the second read it after.
    const program = Effect.suspend(() => {
      passes += 1;
      return passes === 1
        ? Deferred.succeed(slowStarted, true).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as("before the change"),
          )
        : Effect.succeed("after the change");
    });
    let held: Loaded<string, string> = LOADING;
    const step = stepOf<string, string, never>(program, (update) => {
      held = update(held);
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const slow = yield* Effect.forkChild(step);
        yield* Deferred.await(slowStarted);
        yield* step;
        yield* Deferred.succeed(release, true);
        yield* Fiber.join(slow);
      }),
    );
    expect(held).toStrictEqual({ status: "ready", value: "after the change" });
  });
});
