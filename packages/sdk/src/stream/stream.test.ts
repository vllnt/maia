import assert from "node:assert/strict";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { Deferred, Effect, Exit, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError, type StreamRelayEvent } from "../index.js";

import {
  MAX_BUFFERED_FRAMES,
  type ResumeStep,
  resumeStream,
} from "./effect.js";
import type { StreamRelay } from "./stream.js";

type Frame = {
  readonly cursor?: string;
  readonly id: string;
  readonly kind: "error" | "frame" | "gap";
  readonly terminal?: boolean;
};

type Subscribe = { readonly cursor?: string; readonly messageId: string };

const text = (frame: Frame, messageId: string): StreamRelayEvent => ({
  kind: "frame",
  text: JSON.stringify({ ...frame, messageId }),
});

/**
 * A relay that answers its n-th subscription with `scripts[n]`, each frame
 * correlated with that subscription's message ID. It resolves
 * `subscribedAt[n]` when the n-th subscription arrives, so a test waits on
 * that event.
 */
const scriptedRelay = (scripts: readonly (readonly ("closed" | Frame)[])[]) => {
  const subscribed: Subscribe[] = [];
  const subscribedAt = scripts.map(() => Deferred.makeUnsafe<true>());
  const cancelled = { count: 0 };
  const relay: StreamRelay<Subscribe> = (subscribe, onEvent) => {
    const script = scripts[subscribed.length] ?? [];
    const arrived = subscribedAt[subscribed.length];
    subscribed.push(subscribe);
    if (arrived !== undefined)
      Deferred.doneUnsafe(arrived, Effect.succeed(true));
    script.forEach((entry) => {
      onEvent(
        entry === "closed"
          ? { kind: "closed", reason: "lost" }
          : text(entry, subscribe.messageId),
      );
    });
    return Promise.resolve(() => {
      cancelled.count += 1;
    });
  };
  return { cancelled, relay, subscribed, subscribedAt };
};

const decode = (raw: string, messageId: string): Option.Option<Frame> => {
  const parsed = JSON.parse(raw) as Frame & { readonly messageId: string };
  return parsed.messageId === messageId
    ? Option.some({
        id: parsed.id,
        kind: parsed.kind,
        ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
        ...(parsed.terminal === undefined ? {} : { terminal: parsed.terminal }),
      })
    : Option.none();
};

const step = (frame: Frame): ResumeStep => {
  if (frame.kind === "gap") return { kind: "resnapshot" };
  if (frame.kind === "error")
    return {
      error: { code: "policy_denied", message: "Denied.", retryable: false },
      kind: "error",
    };
  return {
    ...(frame.cursor === undefined ? {} : { cursor: frame.cursor }),
    kind: "frame",
  };
};

const resume = (relay: StreamRelay<Subscribe>, after?: string) => {
  let next = 0;
  return resumeStream({
    ...(after === undefined ? {} : { after }),
    decode,
    nextId: () =>
      Effect.sync(() => {
        next += 1;
        return `request_${String(next)}`;
      }),
    relay,
    step,
    subscribe: (messageId, cursor) => ({
      messageId,
      ...(cursor === undefined ? {} : { cursor }),
    }),
    terminal: (frame) => frame.terminal === true,
  });
};

/**
 * Moves the test clock in steps until each subscription has arrived, so the
 * stream's pauses pass whatever number of turns its promises take.
 */
const advanceThrough = (subscriptions: readonly Deferred.Deferred<true>[]) =>
  Effect.forEach(
    subscriptions,
    (arrived) =>
      Effect.raceFirst(
        Deferred.await(arrived),
        Effect.forever(TestClock.adjust("500 millis")),
      ),
    { discard: true },
  );

const ids = (items: Iterable<Frame | { readonly kind: "resnapshot" }>) =>
  [...items].map((item) => ("id" in item ? item.id : item.kind));

void test("resubscribes from the last cursor after a lost relay or a terminal frame, and from none after a gap", async () => {
  const { cancelled, relay, subscribed, subscribedAt } = scriptedRelay([
    [{ cursor: "c1", id: "a", kind: "frame" }, "closed"],
    [
      { cursor: "c2", id: "b", kind: "frame" },
      { cursor: "c3", id: "c", kind: "frame", terminal: true },
    ],
    [{ id: "d", kind: "gap", terminal: true }],
    [{ cursor: "c4", id: "e", kind: "frame" }],
  ]);
  const collected = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(resume(relay), 5)),
      );
      yield* advanceThrough(subscribedAt);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.deepEqual(ids(collected), ["a", "b", "c", "resnapshot", "e"]);
  assert.deepEqual(subscribed, [
    { messageId: "request_1" },
    { cursor: "c1", messageId: "request_2" },
    { cursor: "c3", messageId: "request_3" },
    { messageId: "request_4" },
  ]);
  assert.equal(cancelled.count, 4);
});

void test("starts its first subscription from a cursor the caller already holds", async () => {
  const { relay, subscribed } = scriptedRelay([
    [{ cursor: "c9", id: "a", kind: "frame" }],
  ]);
  const collected = await Effect.runPromise(
    Stream.runCollect(Stream.take(resume(relay, "c8"), 1)),
  );
  assert.deepEqual(ids(collected), ["a"]);
  assert.deepEqual(subscribed, [{ cursor: "c8", messageId: "request_1" }]);
});

void test("an invalid or foreign frame and the Node's error frame fail the stream", async () => {
  const foreign = scriptedRelay([]);
  const invalid: StreamRelay<Subscribe> = (subscribe, onEvent) => {
    onEvent(text({ id: "x", kind: "frame" }, "request_other"));
    return foreign.relay(subscribe, onEvent);
  };
  const refused = scriptedRelay([[{ id: "x", kind: "error", terminal: true }]]);
  const exits = await Promise.all(
    [invalid, refused.relay].map((relay) =>
      Effect.runPromise(Effect.exit(Stream.runCollect(resume(relay)))),
    ),
  );
  assert.deepEqual(
    exits.map((exit) =>
      Exit.isFailure(exit)
        ? Option.getOrUndefined(Exit.findErrorOption(exit))?.code
        : "succeeded",
    ),
    ["invalid_response", "remote_error"],
  );
});

void test("a full buffer and a run of gaps ask for fresh snapshots until the stream gives up", async () => {
  const flood: Frame[] = Array.from(
    { length: MAX_BUFFERED_FRAMES + 1 },
    (_, index) => ({
      cursor: `c${String(index)}`,
      id: `f${String(index)}`,
      kind: "frame",
    }),
  );
  const gap: Frame = { id: "g", kind: "gap", terminal: true };
  const { relay, subscribed, subscribedAt } = scriptedRelay([
    flood,
    [gap],
    [gap],
    [gap],
  ]);
  const exit = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Effect.exit(
          Stream.runCollect(
            Stream.filter(resume(relay), (item) => !("id" in item)),
          ),
        ),
      );
      yield* advanceThrough(subscribedAt);
      return yield* Fiber.join(fiber);
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.equal(
    Exit.isFailure(exit)
      ? Option.getOrUndefined(Exit.findErrorOption(exit))?.code
      : "succeeded",
    "saturated",
  );
  assert.deepEqual(
    subscribed.map((subscribe) => subscribe.cursor),
    [undefined, undefined, undefined, undefined],
  );
});

const refusing: StreamRelay<Subscribe> = () =>
  Promise.reject(new Error("denied"));

/** The error a stream over `relay` fails with. */
const failureOver = async (relay: StreamRelay<Subscribe>) => {
  const exit = await Effect.runPromise(
    Effect.exit(Stream.runCollect(resume(relay))),
  );
  assert.ok(Exit.isFailure(exit));
  return Option.getOrUndefined(Exit.findErrorOption(exit));
};

void test("a relay that cannot subscribe fails the stream instead of retrying", async () => {
  const error = await failureOver(refusing);
  assert.equal(error?.code, "transport_failure");
  assert.equal(
    error?.message,
    "The Maia Node stream relay could not subscribe.",
  );
});

void test("a relay that rejects with the SDK's typed error fails the stream with that error, not a wrapper around it", async () => {
  const typed = new MaiaClientError("saturated", "The relay is full.");
  assert.equal(await failureOver(() => Promise.reject(typed)), typed);
});

const isCollector = (value: unknown): value is () => void =>
  typeof value === "function";

/** Heap in use after a full collection; the flag exposes `gc` to a new context. */
const settledHeap = (): number => {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  if (isCollector(collect)) collect();
  return process.memoryUsage().heapUsed;
};

/** The count of `endingRelay` subscriptions the stream closed. */
const cancelledEnding = { count: 0 };

/** A relay that ends each subscription with one terminal frame, so the stream resubscribes each time. */
const endingRelay: StreamRelay<Subscribe> = (subscribe, onEvent) => {
  queueMicrotask(() => {
    onEvent(
      text(
        { cursor: subscribe.messageId, id: "x", kind: "frame", terminal: true },
        subscribe.messageId,
      ),
    );
  });
  return Promise.resolve(() => {
    cancelledEnding.count += 1;
  });
};

/** Lets the relay's microtask and the stream's promises run before the clock moves. */
const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** The heap that `resubscriptions` more resubscriptions keep, after a warm-up of the same count. */
const heapGrowthOver = (resubscriptions: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runDrain(resume(endingRelay)),
      );
      const pass = Effect.forEach(
        Array.from({ length: resubscriptions }),
        () => Effect.andThen(settle, TestClock.adjust("250 millis")),
        { discard: true },
      );
      yield* pass;
      const before = settledHeap();
      yield* pass;
      const after = settledHeap();
      yield* Fiber.interrupt(fiber);
      return after - before;
    }).pipe(Effect.provide(TestClock.layer())),
  );

/** Before the fix each resubscription nested one more stream and kept about 1.1 KB: 2,000 kept 2.1 MB. */
void test("resubscribing keeps no memory per subscription: a page that reconnects all day holds the same heap", async () => {
  const growth = await heapGrowthOver(2000);
  assert.ok(
    growth < 1024 * 1024,
    `2,000 resubscriptions kept ${String(Math.round(growth / 1024))} KiB`,
  );
  assert.ok(cancelledEnding.count >= 2000, "each subscription is closed");
});
