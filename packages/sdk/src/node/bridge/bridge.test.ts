import assert from "node:assert/strict";
import test from "node:test";

import {
  MAIA_PROTOCOL_VERSION,
  NODE_API_SCHEMA_VERSION,
  type SessionAttachFrame,
} from "@maiaos/protocol";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Spawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import type { Scope } from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";

import { classifyClientError, MaiaClientError } from "../../request/index.js";
import { statusResponse } from "../../testing/node-status.js";

import { openNodeBridge } from "./bridge.js";
import { decodeClientFrame } from "./frame/index.js";
import { endStream } from "./reader.js";
import { makeState, type NodeBridge } from "./state.js";
import { attachSessionOver } from "./subscription.js";

type ClientFrame = NonNullable<ReturnType<typeof decodeClientFrame>>;

const NODE_STATUS = statusResponse("unused").payload.result;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Fake = Effect.Success<ReturnType<typeof fakeBridge>>;

/** What the fake bridge does: how it greets, how it exits, and whether it stops reading its input. */
type FakeOptions = {
  readonly exitCode?: number;
  readonly ready?: object;
  readonly stalled?: boolean;
};

/** A `maia-node bridge` stand-in: records the frames the client writes and lets a test emit the bridge's. */
const fakeBridge = (options: FakeOptions) =>
  Effect.gen(function* () {
    const { exitCode, ready, stalled } = options;
    const output = yield* Queue.unbounded<Uint8Array, Cause.Done>();
    const received: ClientFrame[] = [];
    /** Every line written, valid or not. */
    const lines: string[] = [];
    const emit = (frame: object) =>
      Queue.offer(output, encoder.encode(`${JSON.stringify(frame)}\n`));
    yield* emit({
      protocol: "maia.node.stdio/v1",
      status: NODE_STATUS,
      type: "ready",
      version: "0.1.0",
      ...ready,
    });
    const handle = Spawner.makeHandle({
      all: Stream.empty,
      exitCode:
        exitCode === undefined
          ? Effect.never
          : Effect.succeed(Spawner.ExitCode(exitCode)),
      exitStatus:
        exitCode === undefined
          ? Effect.never
          : Effect.succeed<Spawner.ExitStatus>({
              _tag: "Exited",
              code: Spawner.ExitCode(exitCode),
            }),
      getInputFd: () => Sink.drain,
      getOutputFd: () => Stream.empty,
      isRunning: Effect.succeed(true),
      kill: () => Effect.void,
      pid: Spawner.ProcessId(1),
      stderr: Stream.empty,
      stdin: Sink.forEach((chunk: Uint8Array) =>
        Effect.sync(() => {
          const written = decoder.decode(chunk).split("\n");
          lines.push(...written.filter((line) => line.length > 0));
          received.push(
            ...written.flatMap((line) => decodeClientFrame(line) ?? []),
          );
        }).pipe(Effect.andThen(stalled === true ? Effect.never : Effect.void)),
      ),
      stdout: Stream.fromQueue(output),
      unref: Effect.succeed(Effect.void),
    });
    return { emit, end: Queue.end(output), handle, lines, received };
  });

const heartbeat = (sequence: number, terminal = false): object => ({
  correlationId: "attach_1",
  data: terminal
    ? { reason: "server_shutdown", recovery: "reattach-after-cursor" }
    : { sequence },
  kind: terminal ? "resync" : "heartbeat",
  operationId: "session.attach",
  protocolVersion: MAIA_PROTOCOL_VERSION,
  schemaVersion: NODE_API_SCHEMA_VERSION,
  streamId: "stream_1",
  terminal,
});

const item = (fake: Fake, sequence: number) =>
  fake.emit({
    frame: heartbeat(sequence),
    messageId: "attach_1",
    type: "item",
  });

const attach = (bridge: NodeBridge, messageId = "attach_1") =>
  bridge.attachSession({ sessionId: "session_1" }, { messageId });

const sequences = (frames: readonly SessionAttachFrame[]) =>
  frames.map((frame) =>
    frame.kind === "heartbeat" ? frame.data.sequence : frame.kind,
  );

/** Lets the fake's fibers run, so it has recorded the frames written so far. */
const settle = Effect.forEach(
  Array.from({ length: 20 }),
  () => Effect.yieldNow,
  { discard: true },
);

const run = <TValue>(
  body: (
    fake: Fake,
    bridge: NodeBridge,
  ) => Effect.Effect<TValue, unknown, Scope>,
  options: FakeOptions = {},
) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const fake = yield* fakeBridge(options);
        const bridge = yield* openNodeBridge(fake.handle);
        return yield* body(fake, bridge);
      }),
    ),
  );

void test("subscribes with the Node API subscribe envelope and delivers its items in order until the terminal frame", async () => {
  const frames = await run((fake, bridge) =>
    Effect.gen(function* () {
      const collected = yield* Effect.forkChild(
        Stream.runCollect(attach(bridge)),
      );
      yield* settle;
      assert.deepEqual(fake.received, [
        {
          envelope: {
            kind: "subscribe",
            messageId: "attach_1",
            operationId: "session.attach",
            parameters: { sessionId: "session_1" },
            protocolVersion: MAIA_PROTOCOL_VERSION,
            schemaVersion: NODE_API_SCHEMA_VERSION,
          },
          type: "subscribe",
        },
      ]);
      yield* Effect.forEach([1, 2, 3], (sequence) => item(fake, sequence), {
        discard: true,
      });
      yield* fake.emit({
        frame: heartbeat(0, true),
        messageId: "attach_1",
        type: "item",
      });
      yield* fake.emit({
        messageId: "attach_1",
        reason: "completed",
        type: "end",
      });
      return yield* Fiber.join(collected);
    }),
  );
  assert.deepEqual(sequences([...frames]), [1, 2, 3, "resync"]);
});

void test("unsubscribes when the reader stops, and a later frame of that stream is ignored", async () => {
  const received = await run((fake, bridge) =>
    Effect.gen(function* () {
      const first = Stream.runCollect(Stream.take(attach(bridge), 1));
      const collected = yield* Effect.forkChild(first);
      yield* settle;
      yield* fake.emit({
        frame: heartbeat(1),
        messageId: "attach_1",
        type: "item",
      });
      yield* Fiber.join(collected);
      yield* fake.emit({
        frame: heartbeat(2),
        messageId: "attach_1",
        type: "item",
      });
      yield* settle;
      return fake.received.map((frame) => frame.type);
    }),
  );
  assert.deepEqual(received, ["subscribe", "unsubscribe"]);
});

void test("ends a stream the bridge lost with a transport failure, and one it refused with its code", async () => {
  const outcomes = await run((fake, bridge) =>
    Effect.gen(function* () {
      const lost = yield* Effect.forkChild(
        Effect.exit(Stream.runCollect(attach(bridge, "attach_lost"))),
      );
      const refused = yield* Effect.forkChild(
        Effect.exit(Stream.runCollect(attach(bridge, "attach_refused"))),
      );
      yield* settle;
      yield* fake.emit({
        messageId: "attach_lost",
        reason: "lost",
        type: "end",
      });
      yield* fake.emit({
        code: "saturated",
        messageId: "attach_refused",
        reason: "failure",
        type: "end",
      });
      return [yield* Fiber.join(lost), yield* Fiber.join(refused)];
    }),
  );
  const codes = outcomes.map((outcome) => {
    assert.ok(Exit.isFailure(outcome));
    const error = Exit.findErrorOption(outcome);
    assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
    return error.value.code;
  });
  assert.deepEqual(codes, ["transport_failure", "saturated"]);
});

void test("fails every open stream when the bridge output ends", async () => {
  const outcome = await run((fake, bridge) =>
    Effect.gen(function* () {
      const open = yield* Effect.forkChild(
        Effect.exit(Stream.runCollect(attach(bridge))),
      );
      yield* settle;
      yield* fake.end;
      return yield* Fiber.join(open);
    }),
  );
  assert.ok(Exit.isFailure(outcome));
  const error = Exit.findErrorOption(outcome);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  assert.equal(error.value.code, "transport_failure");
  assert.match(error.value.message, /closed under the Session stream/u);
});

void test("fails a stream whose item is no Session frame", async () => {
  const outcome = await run((fake, bridge) =>
    Effect.gen(function* () {
      const open = yield* Effect.forkChild(
        Effect.exit(Stream.runCollect(attach(bridge))),
      );
      yield* settle;
      yield* fake.emit({
        frame: { kind: "heartbeat" },
        messageId: "attach_1",
        type: "item",
      });
      return yield* Fiber.join(open);
    }),
  );
  assert.ok(Exit.isFailure(outcome));
  const error = Exit.findErrorOption(outcome);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  assert.equal(error.value.code, "invalid_response");
});

void test("keeps a stream through a batch of items of a kind it does not know, which reads as a heartbeat", async () => {
  const frames = await run((fake, bridge) =>
    Effect.gen(function* () {
      const collected = yield* Effect.forkChild(
        Stream.runCollect(Stream.take(attach(bridge), 2)),
      );
      yield* settle;
      yield* fake.emit({
        frame: {
          ...heartbeat(0),
          data: {
            records: [
              {
                epoch: "epoch_1",
                item: { kind: "hologram" },
                itemId: "item_1",
                recordedAt: "2026-11-26T10:00:00.000Z",
                schemaVersion: "maia.session-stream/v1",
                sequence: 6,
                sessionId: "session_1",
                status: "completed",
                turnId: "turn_1",
                type: "item.completed",
              },
            ],
          },
          kind: "records",
        },
        messageId: "attach_1",
        type: "item",
      });
      yield* item(fake, 7);
      return yield* Fiber.join(collected);
    }),
  );
  assert.deepEqual(sequences([...frames]), [6, 7]);
});

void test("fails a reader that falls behind once its bounded buffer is full, keeping what it holds", async () => {
  const result = await run((fake, bridge) =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<boolean>();
      const read: SessionAttachFrame[] = [];
      const open = yield* Effect.forkChild(
        Effect.exit(
          attach(bridge).pipe(
            Stream.mapEffect((frame) =>
              Deferred.await(gate).pipe(Effect.as(frame)),
            ),
            Stream.runForEach((frame) =>
              Effect.sync(() => {
                read.push(frame);
              }),
            ),
          ),
        ),
      );
      yield* settle;
      yield* Effect.forEach(
        Array.from({ length: 600 }, (_, index) => index + 1),
        (sequence) => item(fake, sequence),
        { discard: true },
      );
      yield* settle;
      yield* Deferred.succeed(gate, true);
      return { exit: yield* Fiber.join(open), read };
    }),
  );
  assert.ok(Exit.isFailure(result.exit));
  const error = Exit.findErrorOption(result.exit);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  assert.equal(error.value.code, "transport_failure");
  // It kept the frames it had room for, in order, and none after the gap.
  assert.ok(result.read.length > 0 && result.read.length < 600);
  assert.deepEqual(
    sequences(result.read),
    Array.from({ length: result.read.length }, (_, index) => index + 1),
  );
});

void test("keeps answering requests while streams are open", async () => {
  const status = await run((fake, bridge) =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        ["a", "b", "c", "d"],
        (id) =>
          Effect.forkChild(Stream.runDrain(attach(bridge, `attach_${id}`))),
        { discard: true },
      );
      yield* settle;
      const request = yield* Effect.forkChild(
        bridge.client.status({ messageId: "request_1" }),
      );
      yield* settle;
      yield* fake.emit({
        envelope: {
          correlationId: "request_1",
          kind: "response",
          messageId: "response_1",
          payload: { ok: true, result: NODE_STATUS },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        type: "response",
      });
      return yield* Effect.exit(Fiber.join(request));
    }),
  );
  assert.ok(Exit.isSuccess(status), "the request settles beside four streams");
});

void test("returns the retention block of storage when the Node reports one", async () => {
  const events = { checkpointBlocked: false, excessBytes: 3, oldestAgeMs: 42 };
  const withEvents = {
    ...NODE_STATUS,
    storage: { ...NODE_STATUS.storage, events },
  };
  const status = await run((fake, bridge) =>
    Effect.gen(function* () {
      const request = yield* Effect.forkChild(
        bridge.client.status({ messageId: "request_events" }),
      );
      yield* settle;
      yield* fake.emit({
        envelope: {
          correlationId: "request_events",
          kind: "response",
          messageId: "response_events",
          payload: { ok: true, result: withEvents },
          protocolVersion: MAIA_PROTOCOL_VERSION,
        },
        type: "response",
      });
      return yield* Fiber.join(request);
    }),
  );
  assert.deepEqual(status.storage.events, events);
  assert.equal("events" in NODE_STATUS.storage, false);
});

void test("falls back to legacy status when an older bridge refuses health detail", async () => {
  const messageId = "request_legacy_status";
  const status = await run((fake, bridge) =>
    Effect.gen(function* () {
      const request = yield* Effect.forkChild(
        bridge.client.status({ hostHealth: true, messageId }),
      );
      yield* settle;
      yield* fake.emit({
        code: "invalid_request",
        message: "The bridged request failed runtime validation.",
        messageId,
        type: "failure",
      });
      yield* settle;
      assert.partialDeepStrictEqual(fake.received, [
        { envelope: { payload: { parameters: { hostHealth: true } } } },
        { envelope: { payload: { parameters: {} } } },
      ]);
      yield* fake.emit({
        envelope: statusResponse(messageId),
        type: "response",
      });
      return yield* Fiber.join(request);
    }),
  );
  assert.deepEqual(status, NODE_STATUS);
});

void test("fails a stream the bridge never answered with command_not_implemented when the bridge exits 65, as one built before streams does", async () => {
  const outcome = await run(
    (fake, bridge) =>
      Effect.gen(function* () {
        const open = yield* Effect.forkChild(
          Effect.exit(Stream.runCollect(attach(bridge))),
        );
        yield* settle;
        yield* fake.end;
        return yield* Fiber.join(open);
      }),
    { exitCode: 65 },
  );
  assert.ok(Exit.isFailure(outcome));
  const error = Exit.findErrorOption(outcome);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  assert.equal(error.value.remoteError?.code, "command_not_implemented");
});

void test("keeps a stream that was answered lost, not unsupported, when the bridge exits 65", async () => {
  const outcome = await run(
    (fake, bridge) =>
      Effect.gen(function* () {
        const open = yield* Effect.forkChild(
          Effect.exit(Stream.runCollect(attach(bridge))),
        );
        yield* settle;
        yield* item(fake, 1);
        yield* settle;
        yield* fake.end;
        return yield* Fiber.join(open);
      }),
    { exitCode: 65 },
  );
  assert.ok(Exit.isFailure(outcome));
  const error = Exit.findErrorOption(outcome);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  assert.equal(error.value.remoteError, undefined);
});

/** The error a failed stream or request ended with. */
const failureOf = (outcome: Exit.Exit<unknown, unknown>): MaiaClientError => {
  assert.ok(Exit.isFailure(outcome));
  const error = Exit.findErrorOption(outcome);
  assert.ok(error._tag === "Some" && error.value instanceof MaiaClientError);
  return error.value;
};

void test("keeps the code of a stream the bridge ended in failure, so the caller can tell a final refusal from a loss", async () => {
  const errors = await run((fake, bridge) =>
    Effect.gen(function* () {
      const ids = ["attach_a", "attach_b", "attach_c"];
      const open = yield* Effect.forEach(ids, (id) =>
        Effect.forkChild(Effect.exit(Stream.runCollect(attach(bridge, id)))),
      );
      yield* settle;
      yield* fake.emit({
        code: "session_gone",
        messageId: "attach_a",
        reason: "failure",
        type: "end",
      });
      yield* fake.emit({
        code: "stream_unsupported",
        messageId: "attach_b",
        reason: "failure",
        type: "end",
      });
      yield* fake.emit({
        code: "saturated",
        messageId: "attach_c",
        reason: "failure",
        type: "end",
      });
      return (yield* Effect.forEach(open, Fiber.join)).map(failureOf);
    }),
  );
  assert.deepEqual(
    errors.map((error) => [error.code, error.remoteError?.code]),
    [
      ["remote_error", "session_gone"],
      ["transport_failure", "command_not_implemented"],
      ["saturated", "saturated"],
    ],
  );
  // The bridge wrote the saturated message; the Node did not, so none appears.
  assert.deepEqual(
    errors.map(
      (error) => classifyClientError(error, { mutation: false }).message,
    ),
    [undefined, undefined, undefined],
  );
});

/** One bridged request, settling within a second even if the bridge never answers. */
const bridged = (bridge: NodeBridge, messageId: string, payload: object) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () =>
      bridge.transport.request({
        kind: "request",
        messageId,
        payload,
        protocolVersion: MAIA_PROTOCOL_VERSION,
      }),
  }).pipe(Effect.timeout("1 second"), Effect.exit);

void test("refuses a request the bridge would refuse without sending it, so the bridge stays up for the next call", async () => {
  const outcome = await run((fake, bridge) =>
    Effect.gen(function* () {
      const tooLong = yield* bridged(bridge, "m".repeat(300), {
        method: "node.status",
      });
      const tooBig = yield* bridged(bridge, "request_big", {
        method: "node.status",
        pad: "x".repeat(1_300_000),
      });
      return { lines: [...fake.lines], tooBig, tooLong };
    }),
  );
  assert.equal(failureOf(outcome.tooLong).code, "invalid_request");
  assert.equal(failureOf(outcome.tooBig).code, "invalid_request");
  assert.deepEqual(outcome.lines, []);
});

void test("holds at most four streams, refusing the fifth without sending it", async () => {
  const outcome = await run((fake, bridge) =>
    Effect.gen(function* () {
      yield* Effect.forEach(
        ["a", "b", "c", "d"],
        (id) =>
          Effect.forkChild(Stream.runDrain(attach(bridge, `attach_${id}`))),
        { discard: true },
      );
      yield* settle;
      const fifth = yield* Effect.exit(
        Stream.runDrain(attach(bridge, "attach_e")),
      );
      yield* settle;
      return { fifth, sent: fake.received.map((frame) => frame.type) };
    }),
  );
  assert.equal(failureOf(outcome.fifth).code, "saturated");
  assert.deepEqual(outcome.sent, [
    "subscribe",
    "subscribe",
    "subscribe",
    "subscribe",
  ]);
});

void test("cancels a subscription promptly while the bridge reads nothing", async () => {
  const stopped = await run(
    (_fake, bridge) =>
      Effect.gen(function* () {
        // Each round leaves a subscribe and an unsubscribe waiting for the stalled bridge.
        return yield* Effect.forEach(
          Array.from({ length: 12 }, (_, index) => `attach_${String(index)}`),
          (id) =>
            Effect.gen(function* () {
              const open = yield* Effect.forkChild(
                Stream.runDrain(attach(bridge, id)),
              );
              yield* settle;
              return yield* Fiber.interrupt(open).pipe(
                Effect.timeout("1 second"),
                Effect.exit,
              );
            }),
        ).pipe(Effect.map((exits) => exits.every(Exit.isSuccess)));
      }),
    { stalled: true },
  );
  assert.equal(stopped, true);
});

void test("leaves a newer stream alone when an older reader with its ID finishes late", async () => {
  const sent = await run((fake, bridge) =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<boolean>();
      const older = yield* Effect.forkChild(
        attach(bridge).pipe(
          Stream.mapEffect((frame) =>
            Deferred.await(gate).pipe(Effect.as(frame)),
          ),
          Stream.runDrain,
        ),
      );
      yield* settle;
      yield* item(fake, 1);
      yield* fake.emit({
        messageId: "attach_1",
        reason: "completed",
        type: "end",
      });
      yield* settle;
      const newer = yield* Effect.forkChild(Stream.runDrain(attach(bridge)));
      yield* settle;
      yield* Deferred.succeed(gate, true);
      yield* Fiber.join(older);
      yield* settle;
      const whileOpen = fake.received.map((frame) => frame.type);
      yield* Fiber.interrupt(newer);
      yield* settle;
      return { stopped: fake.received.map((frame) => frame.type), whileOpen };
    }),
  );
  // The older reader sent no unsubscribe; the newer one's came when it stopped.
  assert.deepEqual(sent.whileOpen, ["subscribe", "subscribe"]);
  assert.deepEqual(sent.stopped, ["subscribe", "subscribe", "unsubscribe"]);
});

void test("keeps a stopped stream's ID reserved until its end arrives", async () => {
  const seen = await run((fake, bridge) =>
    Effect.gen(function* () {
      const first = yield* Effect.forkChild(Stream.runDrain(attach(bridge)));
      yield* settle;
      yield* Fiber.interrupt(first);
      yield* settle;
      const early = yield* Stream.runDrain(attach(bridge)).pipe(Effect.flip);
      const beforeEnd = fake.received.map((frame) => frame.type);
      yield* fake.emit({
        messageId: "attach_1",
        reason: "unsubscribed",
        type: "end",
      });
      yield* settle;
      yield* Effect.forkChild(Stream.runDrain(attach(bridge)));
      yield* settle;
      return {
        afterEnd: fake.received.map((frame) => frame.type),
        beforeEnd,
        code: early.code,
      };
    }),
  );
  // The reused ID fails while the old stream's end is due, and sends nothing.
  assert.equal(seen.code, "invalid_request");
  assert.deepEqual(seen.beforeEnd, ["subscribe", "unsubscribe"]);
  assert.deepEqual(seen.afterEnd, ["subscribe", "unsubscribe", "subscribe"]);
});

void test("never frees the ID of a subscribe that is queued, wherever a stop lands", async () => {
  const reused = await run((fake, bridge) =>
    Effect.forEach(
      Array.from({ length: 8 }, (_, steps) => steps),
      (steps) =>
        Effect.gen(function* () {
          const id = `attach_${String(steps)}`;
          const open = yield* Effect.forkChild(
            Stream.runDrain(attach(bridge, id)),
          );
          yield* Effect.forEach(
            Array.from({ length: steps }),
            () => Effect.yieldNow,
          );
          yield* Fiber.interrupt(open);
          yield* settle;
          const wire = fake.received.filter(
            (frame) =>
              frame.type === "subscribe" && frame.envelope.messageId === id,
          );
          const again = yield* Stream.runDrain(attach(bridge, id)).pipe(
            Effect.exit,
            Effect.timeoutOption("30 millis"),
          );
          // A subscribe on the wire keeps its ID until its end; none, and the ID is free.
          return wire.length > 0 && Option.isNone(again);
        }),
    ),
  );
  assert.deepEqual(
    reused,
    Array.from({ length: 8 }, () => false),
  );
});

/** Steps a fiber takes before it attaches; the yield at 2048 ops lands inside the attach near step 2013. */
const SWEEP = Array.from({ length: 41 }, (_, index) => 1995 + index);
/**
 * One scheduler op per step, so the scheduler's 2048-op yield lands on each
 * point of the attach. The iterable hands the generator one effect per step.
 */
const steps = (count: number): Effect.Effect<void> =>
  Effect.gen(function* () {
    const ticks = {
      [Symbol.iterator]: () =>
        Array.from({ length: count }, () => Effect.sync(() => 0)).values(),
    };
    yield* ticks as unknown as Effect.Effect<void>;
  });
const attachAfter = (bridge: NodeBridge, count: number) =>
  Effect.forkChild(
    steps(count).pipe(Effect.andThen(Stream.runDrain(attach(bridge)))),
    { startImmediately: true },
  );
const wireSubscribes = (fake: Fake, id: string) =>
  fake.received.filter(
    (frame) => frame.type === "subscribe" && frame.envelope.messageId === id,
  ).length;

void test("keeps a stopped stream's ID reserved wherever the scheduler yields", async () => {
  const outcomes = await Promise.all(
    SWEEP.map((count) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const state = yield* makeState;
          const options = { messageId: "race" };
          const first = yield* Effect.forkChild(
            steps(count).pipe(
              Effect.andThen(
                Stream.runDrain(
                  attachSessionOver(state)({ sessionId: "session_1" }, options),
                ),
              ),
            ),
            { startImmediately: true },
          );
          yield* Fiber.interrupt(first);
          const sent = (yield* Queue.size(state.outgoing)) > 0;
          const second = yield* Effect.forkChild(
            Stream.runDrain(
              attachSessionOver(state)({ sessionId: "session_1" }, options),
            ),
            { startImmediately: true },
          );
          yield* endStream(state, {
            messageId: "race",
            reason: "unsubscribed",
            type: "end",
          });
          yield* Effect.yieldNow;
          // A subscribe the first attach queued keeps the ID, so the second fails.
          return !sent || Exit.isFailure(second.pollUnsafe() ?? Exit.void);
        }),
      ),
    ),
  );
  assert.deepEqual(
    outcomes,
    SWEEP.map(() => true),
  );
});

void test("admits one stream per ID wherever the scheduler yields", async () => {
  const outcomes = await Promise.all(
    SWEEP.map((count) =>
      run((fake, bridge) =>
        Effect.gen(function* () {
          const twins = [
            yield* attachAfter(bridge, count),
            yield* attachAfter(bridge, count),
          ];
          yield* settle;
          return {
            done: twins.filter((twin) => twin.pollUnsafe() !== undefined)
              .length,
            wire: wireSubscribes(fake, "attach_1"),
          };
        }),
      ),
    ),
  );
  // One subscribe per ID reaches the wire; the twin has failed.
  assert.deepEqual(
    outcomes,
    SWEEP.map(() => ({ done: 1, wire: 1 })),
  );
});

void test("leaves no stream hanging when the bridge closes wherever the scheduler yields", async () => {
  const hanging = await Promise.all(
    SWEEP.map((count) =>
      run((fake, bridge) =>
        Effect.gen(function* () {
          const open = yield* Effect.forkChild(
            steps(count).pipe(Effect.andThen(Stream.runDrain(attach(bridge)))),
            { startImmediately: true },
          );
          yield* fake.end;
          yield* settle;
          yield* Effect.sleep("2100 millis");
          return open.pollUnsafe() === undefined;
        }),
      ),
    ),
  );
  assert.deepEqual(
    hanging,
    SWEEP.map(() => false),
  );
});

void test("holds a cancelled stream's slot until its end, so stopped streams never pile up cleanups", async () => {
  const outcomes = await run(
    (_fake, bridge) =>
      Effect.forEach(
        Array.from({ length: 10 }, (_, index) => `attach_${String(index)}`),
        (id) =>
          Stream.runDrain(attach(bridge, id)).pipe(
            Effect.match({
              onFailure: (error) => error.code,
              onSuccess: () => "ended",
            }),
            Effect.timeoutOption("30 millis"),
            Effect.map(Option.getOrElse(() => "cancelled")),
          ),
      ),
    { stalled: true },
  );
  // Four cancelled streams wait for their ends; the rest never start.
  assert.deepEqual(outcomes, [
    ...Array.from({ length: 4 }, () => "cancelled"),
    ...Array.from({ length: 6 }, () => "saturated"),
  ]);
});

void test("marks a coordinator's subscribe", async () => {
  const principal = await run((fake, bridge) =>
    Effect.gen(function* () {
      yield* Effect.forkChild(
        Stream.runDrain(
          bridge.coordinatorAttachSession(
            { sessionId: "session_1" },
            { messageId: "attach_1" },
          ),
        ),
      );
      yield* settle;
      const [frame] = fake.received;
      return frame?.type === "subscribe" ? frame.principal : undefined;
    }),
  );
  assert.equal(principal, "coordinator");
});
