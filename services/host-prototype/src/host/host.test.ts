import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import { type Cause, Effect, Layer, Queue, Stream } from "effect";
import { expect } from "vitest";

import { encodeFrame, type Frame, messageType } from "../frame/index.js";
import { launchPayload } from "../testing/launch.js";

import { ControlChannel, frameStream, Host } from "./host.js";

const nonce = new Uint8Array(32).fill(3);

/** A host on an in-memory channel: frames go in through `input`, replies come out on `output`. */
const harness = Effect.gen(function* () {
  const input = yield* Queue.unbounded<Frame, Cause.Done>();
  const output = yield* Queue.unbounded<Frame>();
  const channel = Layer.succeed(
    ControlChannel,
    ControlChannel.of({
      frames: Stream.fromQueue(input),
      send: (frame) => Queue.offer(output, frame).pipe(Effect.asVoid),
    }),
  );
  const host = yield* Host.pipe(
    Effect.provide(
      Host.layer.pipe(
        Layer.provide([
          channel,
          NodeChildProcessSpawner.layer,
          NodeCrypto.layerDigest,
        ]),
        Layer.provide([NodeFileSystem.layer, NodePath.layer]),
      ),
    ),
  );
  return { host, input, output };
});

const takeUntil = (
  output: Queue.Queue<Frame>,
  type: number,
  seen: readonly Frame[] = [],
): Effect.Effect<readonly Frame[]> =>
  Queue.take(output).pipe(
    Effect.flatMap((frame) =>
      frame.type === type
        ? Effect.succeed([...seen, frame])
        : takeUntil(output, type, [...seen, frame]),
    ),
  );

it.live("launches one program and reports its output and exit", () =>
  Effect.gen(function* () {
    const { host, input, output } = yield* harness;
    yield* Effect.forkChild(host.serve);
    yield* Queue.offer(input, {
      nonce,
      payload: launchPayload("/bin/sh", ["-c", "printf hi; exit 3"]),
      type: messageType.launch,
    });
    yield* Queue.offer(input, {
      nonce,
      payload: new Uint8Array(0),
      type: messageType.start,
    });
    const frames = yield* takeUntil(output, messageType.exit);
    yield* Queue.end(input);
    expect(frames.map(({ type }) => type)).toStrictEqual([
      messageType.prepared,
      messageType.started,
      messageType.stdoutData,
      messageType.exit,
    ]);
    expect(new TextDecoder().decode(frames[2]?.payload)).toBe("hi");
    expect([...(frames[3]?.payload ?? [])]).toStrictEqual([
      0, 1, 0, 0, 0, 0, 0, 3,
    ]);
    expect(frames[0]?.payload.byteLength).toBe(44);
  }),
);

it.live("fails the connection on a frame out of order", () =>
  Effect.gen(function* () {
    const { host, input, output } = yield* harness;
    yield* Queue.offer(input, {
      nonce,
      payload: new Uint8Array(0),
      type: messageType.start,
    });
    yield* Queue.end(input);
    yield* host.serve;
    const failed = yield* Queue.take(output);
    expect(failed.type).toBe(messageType.failed);
  }),
);

it.live("splits a byte stream into frames across chunk edges", () =>
  Effect.gen(function* () {
    const bytes = encodeFrame({ nonce, payload: Uint8Array.of(1, 2), type: 2 });
    const frames = yield* frameStream(
      Stream.fromIterable([bytes.subarray(0, 20), bytes.subarray(20)]),
    ).pipe(Stream.runCollect);
    expect(frames.map(({ type }) => type)).toStrictEqual([2]);
  }),
);
