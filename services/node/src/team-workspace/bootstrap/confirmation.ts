import { Socket } from "node:net";
import type { Readable } from "node:stream";

import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Effect, Schema, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import type { ConfirmationRecord } from "./binding.js";
import {
  BOOTSTRAP_CHANNEL_DEADLINE_MILLISECONDS,
  BOOTSTRAP_CHANNEL_FILE_DESCRIPTOR,
  BOOTSTRAP_CHANNEL_MAX_BYTES,
} from "./policy.js";

type Frame = { readonly buffer: Buffer; used: number };

const identifier = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u),
);
const confirmationSchema = Schema.Struct({
  commandId: identifier,
  inputDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  nodeEpoch: identifier,
  previewId: identifier,
});
const decodeRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(confirmationSchema),
  { onExcessProperty: "error" },
);

const channelInvalid = (message: string) =>
  makeNodeRuntimeError("bootstrap_channel_invalid", message);

export const openInheritedChannel = (): Readable =>
  new Socket({
    fd: BOOTSTRAP_CHANNEL_FILE_DESCRIPTOR,
    readable: true,
    writable: false,
  });

const destroyAndAwait = (readable: Readable): Effect.Effect<void> =>
  Effect.callback((resume) => {
    if (readable.closed) {
      resume(Effect.void);
      return;
    }
    readable.once("close", () => {
      resume(Effect.void);
    });
    readable.destroy();
  });

const openGuarded = (open: () => Readable): Readable => {
  const readable = open();
  readable.on("error", () => {
    readable.destroy();
  });
  return readable;
};

const acquireReadable = (open: () => Readable) =>
  Effect.acquireRelease(
    Effect.try({
      catch: () => channelInvalid("The inherited channel is not available."),
      try: () => openGuarded(open),
    }),
    destroyAndAwait,
  );

const acquireFrame = Effect.acquireRelease(
  Effect.sync((): Frame => ({
    buffer: Buffer.alloc(BOOTSTRAP_CHANNEL_MAX_BYTES),
    used: 0,
  })),
  (frame) =>
    Effect.sync(() => {
      frame.buffer.fill(0);
      frame.used = 0;
    }),
);

const append = (frame: Frame) => (chunk: Uint8Array) =>
  frame.used + chunk.byteLength > BOOTSTRAP_CHANNEL_MAX_BYTES
    ? Effect.fail(channelInvalid("The confirmation exceeds its size limit."))
    : Effect.sync(() => {
        frame.buffer.set(chunk, frame.used);
        frame.used += chunk.byteLength;
      });

const canonicalText = (record: ConfirmationRecord): string =>
  JSON.stringify({
    commandId: record.commandId,
    inputDigest: record.inputDigest,
    nodeEpoch: record.nodeEpoch,
    previewId: record.previewId,
  });

const frameText = (frame: Frame) =>
  Effect.try({
    catch: () => channelInvalid("The confirmation is not valid UTF-8."),
    try: () =>
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
        frame.buffer.subarray(0, frame.used),
      ),
  });

const decodeFrame = (frame: Frame) =>
  frameText(frame).pipe(
    Effect.flatMap((text) =>
      Effect.try({
        catch: () => channelInvalid("The confirmation record is invalid."),
        try: (): ConfirmationRecord => decodeRecord(text),
      }).pipe(
        Effect.filterOrFail(
          (record) => canonicalText(record) === text,
          () => channelInvalid("The confirmation record is not canonical."),
        ),
      ),
    ),
  );

const failWhenClosedEarly = (
  readable: Readable,
): Effect.Effect<never, NodeRuntimeError> =>
  Effect.callback((resume) => {
    const fail = () => {
      if (!readable.readableEnded)
        resume(
          Effect.fail(channelInvalid("The inherited channel closed early.")),
        );
    };
    if (readable.closed) {
      fail();
      return;
    }
    readable.once("close", fail);
    return Effect.sync(() => {
      readable.off("close", fail);
    });
  });

const readFrame = (open: () => Readable) =>
  Effect.gen(function* () {
    const readable = yield* acquireReadable(open);
    const frame = yield* acquireFrame;
    yield* NodeStream.fromReadable({
      closeOnDone: false,
      evaluate: () => readable,
      onError: () => channelInvalid("The inherited channel failed."),
    }).pipe(
      Stream.runForEach(append(frame)),
      Effect.raceFirst(failWhenClosedEarly(readable)),
    );
    return yield* decodeFrame(frame);
  });

export const readConfirmationRecord = (open: () => Readable) =>
  Effect.scoped(readFrame(open)).pipe(
    Effect.timeoutOrElse({
      duration: BOOTSTRAP_CHANNEL_DEADLINE_MILLISECONDS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "bootstrap_preview_expired",
            "The confirmation did not arrive before its deadline.",
          ),
        ),
    }),
  );
