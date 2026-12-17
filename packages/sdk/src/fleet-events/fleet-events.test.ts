import assert from "node:assert/strict";
import test from "node:test";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import {
  EVENT_KIND_REGISTRY,
  findEventKind,
  MAX_EVENTS_READ_KINDS,
} from "@maiaos/protocol";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  FLEET_EVENT_KINDS,
  type FleetNode,
  type FleetStreamItem,
  type FleetSubscribe,
  type StreamRelayEvent,
} from "../index.js";
import { MAX_BUFFERED_FRAMES } from "../stream/effect.js";

import { watchFleetEventsStream } from "./effect.js";

/** The fleet ask deadline (D-141), written out so that changing the SDK's constant fails these tests. */
const DEADLINE_MS = 12_000;

type Entry = Record<string, unknown>;
/** What a relay does for one subscription: frames to send, or a refusal to subscribe. */
type Script = "refuse" | readonly ("closed" | Entry)[];

const cursor = (position: number) =>
  `ev1.${String(position).padStart(20, "0")}`;

const envelope = (
  seq: number,
  kind: string,
  payload: Record<string, unknown>,
) => ({
  id: `event_0${String(seq).padStart(25, "0")}`,
  kind,
  node: "node_journal",
  payload,
  schemaVersion: "maia.event.v2",
  seq: String(seq),
  source: kind.split(".")[0],
  subject: { id: "session_one", seq: String(seq), type: "session" },
  ts: "2026-11-22T10:00:00.000Z",
  v: 1,
});

const frame = (
  kind: string,
  data: Record<string, unknown>,
  terminal = false,
) => ({
  correlationId: "replaced",
  data,
  kind,
  operationId: "events.watch",
  protocolVersion: "maia.protocol/v1alpha1",
  schemaVersion: "maia.node-api/v1",
  streamId: "stream_one",
  terminal,
});

const snapshot = frame("snapshot", { head: "0", oldest: "0" });
const heartbeat = (position: number) =>
  frame("heartbeat", { head: "0", next: cursor(position), oldest: "0" });
const status = (seq: number, from: string, to: string) =>
  envelope(seq, "session.status.changed", { from, to });
const page = (position: number, ...events: ReturnType<typeof envelope>[]) =>
  frame("event", { events, next: cursor(position) });
const gap = (position: number) =>
  frame("gap", { next: cursor(position), reason: "pruned" }, true);
const reset = (position: number, reason: string) =>
  frame("reset", { next: cursor(position), reason }, true);
const refused = frame(
  "error",
  { error: { code: "frame_invalid", message: "Refused.", retryable: false } },
  true,
);

/** A relay that answers its n-th subscription with `scripts[n]` and can push frames to the latest one. */
const scriptedRelay = (scripts: readonly Script[]) => {
  const subscribed: FleetSubscribe[] = [];
  const cancelled = { count: 0 };
  let latest: ((event: StreamRelayEvent) => void) | undefined;
  let messageId = "";
  const send = (entry: Entry) => {
    latest?.({
      kind: "frame",
      text: JSON.stringify({ ...entry, correlationId: messageId }),
    });
  };
  const relay: FleetNode["relay"] = (subscribe, onEvent) => {
    const script = scripts[subscribed.length] ?? [];
    subscribed.push(subscribe);
    if (script === "refuse") return Promise.reject(new Error("refused"));
    latest = onEvent;
    ({ messageId } = subscribe);
    script.forEach((entry) => {
      if (entry === "closed") onEvent({ kind: "closed", reason: "lost" });
      else send(entry);
    });
    return Promise.resolve(() => {
      cancelled.count += 1;
    });
  };
  return { cancelled, relay, send, subscribed };
};

const turns = async (count: number): Promise<void> => {
  if (count === 0) return;
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  await turns(count - 1);
};

/** Lets the relays' promises resolve and every queued frame cross the merged stream before the test clock moves. */
const settle = Effect.promise(() => turns(20));

const CHUNK = 500;
/** Moves the test clock in steps, so each step can start timers the next step sees. */
const elapse = (millis: number): Effect.Effect<void> =>
  millis <= 0
    ? settle
    : Effect.andThen(
        Effect.andThen(settle, TestClock.adjust(Math.min(millis, CHUNK))),
        elapse(millis - CHUNK),
      );

/** Runs the merged stream on a test clock; `scenario` drives time and reads the items so far. */
const run = (
  nodes: readonly FleetNode[],
  scenario: (items: readonly FleetStreamItem[]) => Effect.Effect<void>,
) => {
  let next = 0;
  const items: FleetStreamItem[] = [];
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runForEach(
          watchFleetEventsStream(nodes, {
            nextId: () =>
              Effect.sync(() => {
                next += 1;
                return `request_${String(next)}`;
              }),
          }),
          (item) =>
            Effect.sync(() => {
              items.push(item);
            }),
        ),
      );
      yield* settle;
      yield* scenario(items);
      yield* Fiber.interrupt(fiber);
      return items;
    }).pipe(Effect.provide(TestClock.layer())),
  );
};

const summary = (items: readonly FleetStreamItem[]) =>
  items.map((item) => {
    if (item.kind === "event")
      return `${item.node}:${item.event.seq}:${String(item.event.payload.to)}`;
    return item.kind === "gap"
      ? `${item.node}:gap:${item.reason}`
      : `${item.node}:${item.state}`;
  });

const sinceOf = (subscribed: readonly FleetSubscribe[]) =>
  subscribed.map((subscribe) => subscribe.parameters.since);

void test("merges the events of two Nodes, and a client sees a turn finish on the second", async () => {
  const a = scriptedRelay([
    [snapshot, page(1, status(1, "starting", "working"))],
  ]);
  const b = scriptedRelay([
    [
      snapshot,
      page(1, status(1, "starting", "idle"), status(2, "idle", "working")),
      page(2, status(3, "working", "done")),
    ],
  ]);
  const items = await run(
    [
      { node: "node-a", relay: a.relay },
      { node: "node-b", relay: b.relay },
    ],
    () => elapse(1000),
  );
  assert.deepEqual(summary(items.filter((item) => item.node === "node-b")), [
    "node-b:live",
    "node-b:1:idle",
    "node-b:2:working",
    "node-b:3:done",
  ]);
  assert.deepEqual(summary(items.filter((item) => item.node === "node-a")), [
    "node-a:live",
    "node-a:1:working",
  ]);
  const subscribe = a.subscribed[0];
  assert.equal(subscribe?.operationId, "events.watch");
  assert.deepEqual(subscribe?.parameters, { kinds: [...FLEET_EVENT_KINDS] });
  assert.deepEqual(
    [a.subscribed[0]?.messageId, b.subscribed[0]?.messageId].sort(),
    ["request_1", "request_2"],
  );
});

void test("resumes a lost relay from its last cursor and applies a replayed event once", async () => {
  const a = scriptedRelay([
    [
      snapshot,
      page(1, status(1, "starting", "working")),
      page(2, status(2, "working", "done")),
      "closed",
    ],
    [
      snapshot,
      page(3, status(2, "working", "done"), status(3, "done", "idle")),
    ],
  ]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(3000),
  );
  assert.deepEqual(sinceOf(a.subscribed), [undefined, cursor(2)]);
  assert.deepEqual(summary(items), [
    "node-a:live",
    "node-a:1:working",
    "node-a:2:done",
    "node-a:3:idle",
  ]);
});

void test("a Node that cannot be reached for a while is asked again from its last cursor, and a replay is applied once", async () => {
  const a = scriptedRelay([
    [
      snapshot,
      page(1, status(1, "starting", "working")),
      page(2, status(2, "working", "done")),
      "closed",
    ],
    "refuse",
    [
      snapshot,
      page(3, status(2, "working", "done"), status(3, "done", "idle")),
    ],
  ]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(8000),
  );
  assert.deepEqual(sinceOf(a.subscribed), [undefined, cursor(2), cursor(2)]);
  assert.deepEqual(summary(items), [
    "node-a:live",
    "node-a:1:working",
    "node-a:2:done",
    "node-a:unknown",
    "node-a:live",
    "node-a:3:idle",
  ]);
});

void test("a replayed page that adds nothing yields no event", async () => {
  const a = scriptedRelay([
    [snapshot, page(1, status(1, "starting", "working")), "closed"],
    [page(1, status(1, "starting", "working"))],
  ]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(3000),
  );
  assert.deepEqual(summary(items), ["node-a:live", "node-a:1:working"]);
});

void test("shows a gap when retention outran the stream, and continues from the cursor the Node names", async () => {
  const a = scriptedRelay([
    [snapshot, page(1, status(1, "starting", "working")), gap(40)],
    [page(41, status(41, "working", "done"))],
  ]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(1000),
  );
  assert.deepEqual(summary(items), [
    "node-a:live",
    "node-a:1:working",
    "node-a:gap:pruned",
    "node-a:41:done",
  ]);
  assert.deepEqual(sinceOf(a.subscribed), [undefined, cursor(40)]);
});

void test("a reset that replaced the journal starts its sequence over; one that did not keeps what was handed on", async () => {
  const replaced = scriptedRelay([
    [page(5, status(5, "starting", "working")), reset(0, "epoch_changed")],
    [page(1, status(1, "starting", "idle"))],
  ]);
  const kept = scriptedRelay([
    [page(5, status(5, "starting", "working")), reset(0, "cursor_expired")],
    [page(5, status(5, "starting", "working"), status(6, "working", "done"))],
  ]);
  const [afterReplace, afterExpiry] = await Promise.all(
    [replaced, kept].map((script) =>
      run([{ node: "node-a", relay: script.relay }], () => elapse(1000)),
    ),
  );
  assert.deepEqual(summary(afterReplace ?? []), [
    "node-a:live",
    "node-a:5:working",
    "node-a:gap:epoch_changed",
    "node-a:1:idle",
  ]);
  assert.deepEqual(summary(afterExpiry ?? []), [
    "node-a:live",
    "node-a:5:working",
    "node-a:gap:cursor_expired",
    "node-a:6:done",
  ]);
});

void test("a Node silent for the fleet ask deadline shows unknown, a frame brings it back, and heartbeats keep it live", async () => {
  const a = scriptedRelay([[snapshot]]);
  const seen: string[][] = [];
  await run([{ node: "node-a", relay: a.relay }], (items) =>
    Effect.gen(function* () {
      yield* elapse(DEADLINE_MS - 1);
      seen.push(summary(items));
      yield* elapse(1);
      seen.push(summary(items));
      a.send(heartbeat(1));
      yield* elapse(5000);
      seen.push(summary(items));
      a.send(heartbeat(2));
      yield* elapse(DEADLINE_MS - 1);
      seen.push(summary(items));
      yield* elapse(1);
      seen.push(summary(items));
    }),
  );
  assert.deepEqual(seen, [
    ["node-a:live"],
    ["node-a:live", "node-a:unknown"],
    ["node-a:live", "node-a:unknown", "node-a:live"],
    ["node-a:live", "node-a:unknown", "node-a:live"],
    ["node-a:live", "node-a:unknown", "node-a:live", "node-a:unknown"],
  ]);
});

void test("a Node that never answers shows unknown at the deadline", async () => {
  const a = scriptedRelay([[]]);
  const seen: string[][] = [];
  await run([{ node: "node-a", relay: a.relay }], (items) =>
    Effect.gen(function* () {
      yield* elapse(DEADLINE_MS - 1);
      seen.push(summary(items));
      yield* elapse(1);
      seen.push(summary(items));
    }),
  );
  assert.deepEqual(seen, [[], ["node-a:unknown"]]);
});

void test("a Node that cannot be subscribed shows unknown at once, is asked again, and the others go on", async () => {
  const a = scriptedRelay([
    "refuse",
    [snapshot, page(1, status(1, "starting", "idle"))],
  ]);
  const b = scriptedRelay([
    [snapshot, page(1, status(1, "starting", "working"))],
  ]);
  const items = await run(
    [
      { node: "node-a", relay: a.relay },
      { node: "node-b", relay: b.relay },
    ],
    () => elapse(3000),
  );
  assert.deepEqual(summary(items.filter((item) => item.node === "node-b")), [
    "node-b:live",
    "node-b:1:working",
  ]);
  assert.deepEqual(summary(items.filter((item) => item.node === "node-a")), [
    "node-a:unknown",
    "node-a:live",
    "node-a:1:idle",
  ]);
  assert.equal(a.subscribed.length, 2);
});

void test("a Node that refuses its cursor shows unknown and a gap, then starts over from the oldest event", async () => {
  const a = scriptedRelay([
    [snapshot, page(1, status(1, "starting", "working")), refused],
    [snapshot, page(1, status(1, "starting", "working"))],
  ]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(3000),
  );
  assert.deepEqual(summary(items), [
    "node-a:live",
    "node-a:1:working",
    "node-a:unknown",
    "node-a:gap:restarted",
    "node-a:live",
    "node-a:1:working",
  ]);
  assert.deepEqual(sinceOf(a.subscribed), [undefined, undefined]);
});

void test("an invalid frame shows unknown, and the Node is asked again", async () => {
  const a = scriptedRelay([]);
  const broken: FleetNode["relay"] = (subscribe, onEvent) => {
    onEvent({ kind: "frame", text: "not json" });
    return a.relay(subscribe, onEvent);
  };
  const items = await run([{ node: "node-a", relay: broken }], () =>
    elapse(3000),
  );
  assert.deepEqual(summary(items), ["node-a:unknown"]);
  assert.equal(a.subscribed.length, 2);
});

void test("an overflowing buffer yields a gap and starts over without a cursor", async () => {
  const flood = Array.from({ length: MAX_BUFFERED_FRAMES + 1 }, (_, index) =>
    heartbeat(index + 1),
  );
  const a = scriptedRelay([[snapshot, ...flood], [snapshot]]);
  const items = await run([{ node: "node-a", relay: a.relay }], () =>
    elapse(30_000),
  );
  assert.ok(summary(items).includes("node-a:gap:restarted"));
  assert.equal(sinceOf(a.subscribed)[1], undefined);
});

void test("every fleet kind is a public journal kind and fits one filter", () => {
  FLEET_EVENT_KINDS.forEach((kind) => {
    assert.equal(findEventKind(kind)?.exposure, "public", kind);
  });
  assert.ok(FLEET_EVENT_KINDS.length <= MAX_EVENTS_READ_KINDS);
});

/** The journal sources the fleet stream covers: Session status, activity and worktree outcomes, inbox items, goal drift and Node health. */
const FLEET_SOURCES = new Set([
  "approval",
  "drift",
  "interaction",
  "node",
  "session",
]);

void test("the fleet stream carries every public kind of its sources: a new one is added to it or left out here", () => {
  const publicKinds = EVENT_KIND_REGISTRY.filter(
    ({ exposure, source }) =>
      exposure === "public" && FLEET_SOURCES.has(source),
  ).map(({ kind }) => kind);
  assert.deepEqual([...FLEET_EVENT_KINDS].sort(), publicKinds.sort());
});

const isCollector = (value: unknown): value is () => void =>
  typeof value === "function";

/** `gc` from a new context, built once: the flag exposes it to contexts made after the flag. */
const collector = (): (() => void) => {
  setFlagsFromString("--expose-gc");
  const collect: unknown = runInNewContext("gc");
  assert.ok(isCollector(collect), "gc is exposed to a new context");
  return collect;
};

const SETTLED_BYTES = 8 * 1024;
const MAX_COLLECTIONS = 10;

/** Heap in use once a further full collection frees under 8 KiB: one collection can leave a replaced table behind. */
const settledHeap = (collect: () => void): number => {
  const collectUntilSettled = (previous: number, rounds: number): number => {
    collect();
    const heap = process.memoryUsage().heapUsed;
    return rounds === 1 || Math.abs(previous - heap) < SETTLED_BYTES
      ? heap
      : collectUntilSettled(heap, rounds - 1);
  };
  return collectUntilSettled(Number.POSITIVE_INFINITY, MAX_COLLECTIONS);
};

/** The middle sample of an odd count. */
const median = (samples: readonly number[]): number =>
  samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)] ?? 0;

const kib = (bytes: number): string => String(Math.round(bytes / 1024));

/** A relay that refuses every subscription. */
const refusing: FleetNode["relay"] = () => Promise.reject(new Error("refused"));

const BATCH_TRIES = 1000;
const BATCHES = 5;
/** Settled batches grow under 64 KiB; the leak below kept 1.3 MB in every batch. */
const BATCH_BUDGET = 256 * 1024;

/**
 * Before the fix each try nested one more stream and kept it: 1,000 tries kept about 1.3 MB.
 * One-time growth (a hash table doubling, compiled code) adds up to 0.9 MB to
 * whichever batch it falls in, so the verdict is the median batch: a leak grows
 * every batch, a one-time step grows one.
 */
void test("asking an unreachable Node again keeps no memory per try: a fleet view open all day holds the same heap", async () => {
  const collect = collector();
  const tries = (count: number) =>
    Effect.forEach(
      Array.from({ length: count }),
      () => Effect.andThen(settle, TestClock.adjust("2 seconds")),
      { discard: true },
    );
  const batch = Effect.gen(function* () {
    const before = settledHeap(collect);
    yield* tries(BATCH_TRIES);
    return settledHeap(collect) - before;
  });
  const growths = await Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(
        Stream.runDrain(
          watchFleetEventsStream([{ node: "node-a", relay: refusing }], {
            nextId: () => Effect.succeed("request_1"),
          }),
        ),
      );
      yield* tries(BATCH_TRIES);
      const measured = yield* Effect.forEach(
        Array.from({ length: BATCHES }),
        () => batch,
      );
      yield* Fiber.interrupt(fiber);
      return measured;
    }).pipe(Effect.provide(TestClock.layer())),
  );
  assert.ok(
    median(growths) < BATCH_BUDGET,
    `1,000 tries kept a median of ${kib(median(growths))} KiB (batches: ${growths.map(kib).join(", ")} KiB)`,
  );
});
