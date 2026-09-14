import type { Readable } from "node:stream";

import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Context, Effect, Layer, Ref, Stream } from "effect";
import * as Schema from "effect/Schema";

const BOOTSTRAP_CONFIRMATION_MAX_BYTES = 4 * 1024;
const BOOTSTRAP_CONFIRMATION_READ_DEADLINE = "5 minutes";

export type BootstrapConfirmationErrorCode =
  | "bootstrap_binding_mismatch"
  | "bootstrap_channel_invalid"
  | "bootstrap_preview_expired";

export class BootstrapConfirmationError extends Error {
  readonly _tag = "BootstrapConfirmationError";

  constructor(
    readonly code: BootstrapConfirmationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BootstrapConfirmationError";
  }
}

const channelInvalid = (): BootstrapConfirmationError =>
  new BootstrapConfirmationError(
    "bootstrap_channel_invalid",
    "The inherited bootstrap confirmation channel is invalid.",
  );

const bindingMismatch = (): BootstrapConfirmationError =>
  new BootstrapConfirmationError(
    "bootstrap_binding_mismatch",
    "The inherited bootstrap confirmation does not match its preview.",
  );

const previewExpired = (): BootstrapConfirmationError =>
  new BootstrapConfirmationError(
    "bootstrap_preview_expired",
    "The inherited bootstrap confirmation read deadline elapsed.",
  );

export type BootstrapConfirmationStream = {
  readonly close: Effect.Effect<void>;
  readonly read: Stream.Stream<Uint8Array, BootstrapConfirmationError>;
};

export type BootstrapConfirmationBinding = {
  readonly commandId: string;
  readonly inputDigest: string;
  readonly nodeEpoch: string;
  readonly previewId: string;
};

const identifierEffectSchema = Schema.String.check(
  Schema.isLengthBetween(1, 128),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
);

const confirmationFrameEffectSchema = Schema.Struct({
  commandId: identifierEffectSchema,
  inputDigest: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u)),
  kind: Schema.Literal("team-workspace.bootstrap.confirmation"),
  nodeEpoch: identifierEffectSchema,
  previewId: identifierEffectSchema,
  schemaVersion: Schema.Literal(1),
});

export type BootstrapConfirmationFrame =
  typeof confirmationFrameEffectSchema.Type;

const decodeFrame = (
  bytes: Uint8Array,
): Effect.Effect<BootstrapConfirmationFrame, BootstrapConfirmationError> =>
  Effect.try({
    catch: channelInvalid,
    try: () => {
      const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      if (text.length === 0 || text.trim() !== text) throw channelInvalid();
      return JSON.parse(text) as unknown;
    },
  }).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(confirmationFrameEffectSchema, {
        errors: "all",
        onExcessProperty: "error",
        reportInput: false,
      }),
    ),
    Effect.mapError(channelInvalid),
  );

const readToEof = Effect.fn("BootstrapConfirmationReader.readToEof")(function* (
  stream: Stream.Stream<Uint8Array, BootstrapConfirmationError>,
): Effect.fn.Return<Uint8Array, BootstrapConfirmationError> {
  const buffer = new Uint8Array(BOOTSTRAP_CONFIRMATION_MAX_BYTES + 1);
  return yield* Stream.runFoldEffect(
    stream,
    () => 0,
    (offset, chunk) => {
      const next = offset + chunk.byteLength;
      if (next > BOOTSTRAP_CONFIRMATION_MAX_BYTES) {
        return Effect.fail(channelInvalid());
      }
      buffer.set(chunk, offset);
      return Effect.succeed(next);
    },
  ).pipe(
    Effect.map((length) => buffer.slice(0, length)),
    Effect.ensuring(Effect.sync(() => buffer.fill(0))),
  );
});

const matchesBinding = (
  frame: BootstrapConfirmationFrame,
  expected: BootstrapConfirmationBinding,
): boolean =>
  frame.commandId === expected.commandId &&
  frame.inputDigest === expected.inputDigest &&
  frame.nodeEpoch === expected.nodeEpoch &&
  frame.previewId === expected.previewId;

const readConfirmation = Effect.fn("BootstrapConfirmationReader.read")(
  function* (
    stream: BootstrapConfirmationStream,
    consumed: Ref.Ref<boolean>,
    expected: BootstrapConfirmationBinding,
  ): Effect.fn.Return<BootstrapConfirmationFrame, BootstrapConfirmationError> {
    const available = yield* Ref.modify(consumed, (value) => [!value, true]);
    if (!available) return yield* Effect.fail(channelInvalid());

    const bytes = yield* readToEof(stream.read).pipe(
      Effect.timeoutOrElse({
        duration: BOOTSTRAP_CONFIRMATION_READ_DEADLINE,
        orElse: () => Effect.fail(previewExpired()),
      }),
    );
    return yield* decodeFrame(bytes).pipe(
      Effect.ensuring(Effect.sync(() => bytes.fill(0))),
      Effect.flatMap((frame) =>
        matchesBinding(frame, expected)
          ? Effect.succeed(frame)
          : Effect.fail(bindingMismatch()),
      ),
    );
  },
);

export class BootstrapConfirmationReader extends Context.Service<
  BootstrapConfirmationReader,
  {
    readonly read: (
      expected: BootstrapConfirmationBinding,
    ) => Effect.Effect<BootstrapConfirmationFrame, BootstrapConfirmationError>;
  }
>()("@maiaos/node/team-workspace/BootstrapConfirmationReader") {
  static readonly layer = (stream: BootstrapConfirmationStream) =>
    Layer.effect(
      BootstrapConfirmationReader,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => stream.close);
        const consumed = yield* Ref.make(false);
        return BootstrapConfirmationReader.of({
          read: (expected) => readConfirmation(stream, consumed, expected),
        });
      }),
    );
}

const closeReadable = (readable: Readable): Effect.Effect<void> =>
  Effect.callback((resume) => {
    if (readable.closed) {
      resume(Effect.void);
      return;
    }
    const done = (): void => {
      readable.off("close", done);
      resume(Effect.void);
    };
    readable.once("close", done);
    readable.destroy();
    return Effect.sync(() => readable.off("close", done));
  });

/**
 * Adapts an explicitly supplied, ownership-transferred Node Readable. The
 * bootstrap composition qualifies the inherited channel and transfers its
 * readable endpoint; this boundary neither probes a descriptor nor opens a
 * listener, file, or FIFO.
 */
export const makeNodeBootstrapConfirmationStream = (
  readable: Readable,
): BootstrapConfirmationStream => ({
  close: closeReadable(readable),
  read: NodeStream.fromReadable<Uint8Array, BootstrapConfirmationError>({
    chunkSize: BOOTSTRAP_CONFIRMATION_MAX_BYTES + 1,
    evaluate: () => readable,
    onError: channelInvalid,
  }),
});
