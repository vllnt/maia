import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePath from "@effect/platform-node-shared/NodePath";
import { it } from "@effect/vitest";
import {
  type Cause,
  Effect,
  Layer,
  Queue,
  Ref,
  Sink,
  Stdio,
  Stream,
} from "effect";
import { expect } from "vitest";

import {
  concatBytes,
  encodeFrame,
  type Frame,
  messageType,
  splitFrames,
} from "../frame/index.js";
import { launchPayload } from "../testing/launch.js";

import { ControlChannel, frameStream, Host } from "./host.js";

const nonce = new Uint8Array(32).fill(3);

/** The host's layer on a given control channel. */
const hostLayer = (channel: Layer.Layer<ControlChannel>) =>
  Host.layer.pipe(
    Layer.provide([
      channel,
      NodeChildProcessSpawner.layer,
      NodeCrypto.layerDigest,
    ]),
    Layer.provide([NodeFileSystem.layer, NodePath.layer]),
  );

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
  const host = yield* Host.pipe(Effect.provide(hostLayer(channel)));
  return { host, input, output };
});

const startFrame = {
  nonce,
  payload: new Uint8Array(0),
  type: messageType.start,
};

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
    yield* Queue.offer(input, startFrame);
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
    yield* Queue.offer(input, startFrame);
    yield* Queue.end(input);
    const error = yield* Effect.flip(host.serve);
    expect(error.reason).toBe("messageInvalid");
    const failed = yield* Queue.take(output);
    expect(failed.type).toBe(messageType.failed);
  }),
);

it.live(
  "writes FAILED to standard output before a protocol error ends the host",
  () =>
    Effect.gen(function* () {
      const written = yield* Ref.make<Uint8Array>(new Uint8Array(0));
      const stdio = Stdio.layerTest({
        stdin: Stream.make(encodeFrame(startFrame)),
        stdout: () =>
          Sink.forEach((chunk: string | Uint8Array) =>
            Ref.update(written, (all) =>
              concatBytes(
                all,
                typeof chunk === "string"
                  ? new TextEncoder().encode(chunk)
                  : chunk,
              ),
            ),
          ),
      });
      const error = yield* Host.pipe(
        Effect.flatMap((host) => host.serve),
        Effect.provide(
          hostLayer(ControlChannel.layerStdio.pipe(Layer.provide(stdio))),
        ),
        Effect.flip,
      );
      expect(error.reason).toBe("messageInvalid");
      const split = splitFrames(yield* Ref.get(written));
      expect(
        split.ok ? split.frames.map(({ type }) => type) : [],
      ).toStrictEqual([messageType.failed]);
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

it.live("fails on a partial frame left when the byte stream ends", () =>
  Effect.gen(function* () {
    const bytes = encodeFrame({ nonce, payload: Uint8Array.of(1, 2), type: 2 });
    const error = yield* frameStream(
      Stream.fromIterable([bytes, bytes.subarray(0, 20)]),
    ).pipe(Stream.runCollect, Effect.flip);
    expect(error.reason).toBe("frameInvalid");
  }),
);
