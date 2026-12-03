import assert from "node:assert/strict";
import test from "node:test";

import { Cause, Effect, Exit, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";

import { MaiaClientError, type StreamRelayEvent } from "../index.js";

import { watchSessionStream } from "./effect.js";
import type { SessionWatchItem, SessionWatchSubscribe } from "./item.js";

type Script = readonly ("closed" | Record<string, unknown>)[];

const frame = (body: Record<string, unknown>, messageId: string) =>
  JSON.stringify({
    correlationId: messageId,
    operationId: "session.attach",
    protocolVersion: "maia.protocol/v1alpha1",
    schemaVersion: "maia.node-api/v1",
    streamId: "stream_one",
    terminal: false,
    ...body,
  });

const attached = (mode: "replay" | "snapshot", epoch = "epoch_one") => ({
  data: { epoch, mode, sessionId: "session_one" },
  kind: "attached",
});

const record = (sequence: number, epoch = "epoch_one") => ({
  epoch,
  recordedAt: "2026-11-26T10:00:00.000Z",
  schemaVersion: "maia.session-stream/v1",
  sequence,
  sessionId: "session_one",
  turnId: "turn_one",
  type: "turn.started",
});

const records = (...sequences: readonly number[]) => ({
  data: { records: sequences.map((sequence) => record(sequence)) },
  kind: "records",
});

const synchronized = (sequence: number) => ({
  data: { openItems: [], sequence },
  kind: "synchronized",
});

const resync = {
  data: { reason: "backpressure", recovery: "reattach-after-cursor" },
  kind: "resync",
  terminal: true,
};

/** A relay that answers its n-th subscription with `scripts[n]` and records what it saw. */
const scriptedRelay = (scripts: readonly Script[]) => {
  const subscribed: SessionWatchSubscribe[] = [];
  const cancelled = { count: 0 };
  const relay = (
    subscribe: SessionWatchSubscribe,
    onEvent: (event: StreamRelayEvent) => void,
  ) => {
    const script = scripts[subscribed.length] ?? [];
    subscribed.push(subscribe);
    script.forEach((entry) => {
      onEvent(
        entry === "closed"
          ? { kind: "closed", reason: "lost" }
          : { kind: "frame", text: frame(entry, subscribe.messageId) },
      );
    });
    return Promise.resolve(() => {
      cancelled.count += 1;
    });
  };
  return { cancelled, relay, subscribed };
};

const settle = Effect.promise(
  () =>
    new Promise<void>((resolve) => {
      setImmediate(resolve);
    }),
);

/** Fails once the stream has had every clock step and more turns without reaching `count` items. */
const stalled = (count: number) =>
  Effect.andThen(
    Effect.forEach(Array.from({ length: 20 }), () => settle, { discard: true }),
    Effect.fail(
      new MaiaClientError(
        "transport_failure",
        `The stream stopped before ${String(count)} items.`,
      ),
    ),
  );

/** The first `count` items under a test clock that moves 500 ms per step. */
const take = (
  relay: ReturnType<typeof scriptedRelay>["relay"],
  count: number,
  after?: { readonly epoch: string; readonly sequence: number },
) => {
  let next = 0;
  return Effect.runPromiseExit(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runCollect(
          Stream.take(
            watchSessionStream(relay, {
              ...(after === undefined ? {} : { after }),
              nextId: () => Effect.sync(() => `request_${String((next += 1))}`),
              sessionId: "session_one",
            }),
            count,
          ),
        ),
      );
      yield* Effect.forEach(
        Array.from({ length: 12 }),
        () => Effect.andThen(settle, TestClock.adjust("500 millis")),
        { discard: true },
      );
      return yield* Effect.raceFirst(Fiber.join(fiber), stalled(count));
    }).pipe(Effect.provide(TestClock.layer())),
  );
};

const collected = async (
  relay: ReturnType<typeof scriptedRelay>["relay"],
  count: number,
  after?: { readonly epoch: string; readonly sequence: number },
): Promise<readonly SessionWatchItem[]> => {
  const exit = await take(relay, count, after);
  assert.ok(Exit.isSuccess(exit), String(Exit.isFailure(exit) && exit.cause));
  return [...exit.value];
};

/** Each item as a short label; a records item lists its sequences. */
const labels = (items: readonly SessionWatchItem[]) =>
  items.map((item) =>
    item.kind === "records"
      ? item.records.map(({ sequence }) => String(sequence)).join(",")
      : item.kind,
  );

const delivered = (items: readonly SessionWatchItem[]) =>
  items.flatMap((item) =>
    item.kind === "records" ? item.records.map(({ sequence }) => sequence) : [],
  );

const afters = (subscribed: readonly SessionWatchSubscribe[]) =>
  subscribed.map((subscribe) => subscribe.parameters.after);

void test("reattaches after the last record it handed on when the relay drops, with no lost and no repeated record", async () => {
  const { relay, subscribed } = scriptedRelay([
    [attached("snapshot"), records(1, 2, 3), synchronized(3), "closed"],
    [attached("replay"), records(4, 5), synchronized(5)],
  ]);
  const items = await collected(relay, 5);
  assert.deepEqual(labels(items), [
    "resync",
    "1,2,3",
    "synchronized",
    "4,5",
    "synchronized",
  ]);
  assert.deepEqual(delivered(items), [1, 2, 3, 4, 5]);
  assert.deepEqual(afters(subscribed), [
    undefined,
    { epoch: "epoch_one", sequence: 3 },
  ]);
  assert.equal(subscribed[1]?.messageId, "request_2");
});

void test("skips an item of a kind it does not know and keeps the stream, as a reader older than the Node's vocabulary must", async () => {
  const hologram = {
    ...record(2),
    item: { kind: "hologram" },
    itemId: "item_2",
    status: "completed",
    type: "item.completed",
  };
  const { relay, subscribed } = scriptedRelay([
    [
      attached("snapshot"),
      { data: { records: [record(1), hologram] }, kind: "records" },
      { data: { records: [hologram] }, kind: "records" },
      records(3),
      synchronized(3),
    ],
  ]);
  const items = await collected(relay, 4);
  assert.deepEqual(labels(items), ["resync", "1", "3", "synchronized"]);
  assert.equal(subscribed.length, 1);
});

void test("the Node's resync reattaches after the cursor instead of starting over", async () => {
  const { relay, subscribed } = scriptedRelay([
    [attached("snapshot"), records(1, 2), synchronized(2), resync],
    [attached("replay"), records(3), synchronized(3)],
  ]);
  const items = await collected(relay, 5);
  assert.deepEqual(labels(items), [
    "resync",
    "1,2",
    "synchronized",
    "3",
    "synchronized",
  ]);
  assert.deepEqual(afters(subscribed), [
    undefined,
    { epoch: "epoch_one", sequence: 2 },
  ]);
});

void test("a snapshot on reattach, as after a new epoch or a cursor past the replay bounds, yields resync before its records", async () => {
  const { relay, subscribed } = scriptedRelay([
    [attached("replay"), records(8), "closed"],
    [attached("snapshot", "epoch_two"), records(1), synchronized(1)],
  ]);
  const items = await collected(relay, 4, { epoch: "epoch_one", sequence: 7 });
  assert.deepEqual(labels(items), ["8", "resync", "1", "synchronized"]);
  assert.deepEqual(afters(subscribed), [
    { epoch: "epoch_one", sequence: 7 },
    { epoch: "epoch_one", sequence: 8 },
  ]);
});

void test("a schema-invalid record fails the stream with a typed error instead of skipping it", async () => {
  const invalid = {
    data: { records: [{ ...record(1), sequence: 0 }] },
    kind: "records",
  };
  const { relay, subscribed } = scriptedRelay([
    [attached("snapshot"), invalid],
  ]);
  const exit = await take(relay, 3);
  assert.ok(Exit.isFailure(exit));
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "invalid_response");
  assert.equal(subscribed.length, 1);
});

void test("the Node's error frame fails the stream with its error", async () => {
  const { relay } = scriptedRelay([
    [
      {
        data: {
          error: {
            code: "resource_not_found",
            message: "The Session does not exist.",
            retryable: false,
          },
        },
        kind: "error",
        terminal: true,
      },
    ],
  ]);
  const exit = await take(relay, 1);
  assert.ok(Exit.isFailure(exit));
  const error = Option.getOrUndefined(Cause.findErrorOption(exit.cause));
  assert.ok(error instanceof MaiaClientError);
  assert.equal(error.code, "remote_error");
  assert.equal(error.remoteError?.code, "resource_not_found");
});

void test("stopping the stream cancels the subscription", async () => {
  const { cancelled, relay } = scriptedRelay([
    [attached("snapshot"), records(1)],
  ]);
  await collected(relay, 2);
  assert.equal(cancelled.count, 1);
});
