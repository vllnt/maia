import { type Cause, Effect, Queue, Schema, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  MAX_SCREEN_REPLY_BYTES,
  MAX_SCREEN_REQUEST_BYTES,
  SCREEN_RPC_TIMEOUT_MS,
  type ScreenSidecarRequest,
  type ScreenSidecarSnapshot,
  transport,
} from "./contract.js";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export type LineOutcome =
  | { readonly kind: "eof" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "overflow" };

type LineBuffer = {
  failed: boolean;
  readonly parts: Uint8Array[];
  total: number;
};

const pushPart = (
  buffer: LineBuffer,
  part: Uint8Array,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<boolean> => {
  if (buffer.total + part.byteLength > MAX_SCREEN_REPLY_BYTES) {
    buffer.failed = true;
    return Queue.offer(replies, { kind: "overflow" }).pipe(Effect.as(false));
  }
  buffer.parts.push(part);
  buffer.total += part.byteLength;
  return Effect.succeed(true);
};

const flushLine = (
  buffer: LineBuffer,
  replies: Queue.Queue<LineOutcome>,
): Effect.Effect<void> => {
  const bytes = new Uint8Array(buffer.total);
  buffer.parts.reduce((offset, part) => {
    bytes.set(part, offset);
    return offset + part.byteLength;
  }, 0);
  buffer.parts.length = 0;
  buffer.total = 0;
  const text = decoder.decode(bytes);
  return text.length === 0
    ? Effect.void
    : Queue.offer(replies, { kind: "line", text }).pipe(Effect.asVoid);
};

const consumeChunk = (
  buffer: LineBuffer,
  replies: Queue.Queue<LineOutcome>,
  slice: { readonly chunk: Uint8Array; readonly start: number },
): Effect.Effect<void> => {
  if (buffer.failed || slice.start >= slice.chunk.byteLength)
    return Effect.void;
  const newline = slice.chunk.indexOf(10, slice.start);
  if (newline === -1) {
    return pushPart(buffer, slice.chunk.subarray(slice.start), replies).pipe(
      Effect.asVoid,
    );
  }
  const part = slice.chunk.subarray(slice.start, newline);
  const next = { chunk: slice.chunk, start: newline + 1 };
  return pushPart(buffer, part, replies).pipe(
    Effect.flatMap((ok) =>
      ok
        ? flushLine(buffer, replies).pipe(
            Effect.andThen(
              Effect.suspend(() => consumeChunk(buffer, replies, next)),
            ),
          )
        : Effect.void,
    ),
  );
};

const sidecarReplySchema = Schema.Union([
  Schema.Struct({
    altScreen: Schema.Boolean,
    cols: Schema.Number,
    cursor: Schema.Struct({
      col: Schema.Number,
      row: Schema.Number,
      visible: Schema.Boolean,
    }),
    ok: Schema.Literal(true),
    rows: Schema.Array(Schema.String),
    rowsCount: Schema.Number,
    title: Schema.String,
  }),
  Schema.Struct({ ok: Schema.Literal(true) }),
  Schema.Struct({
    code: Schema.optional(Schema.String),
    error: Schema.optional(Schema.String),
    ok: Schema.Literal(false),
  }),
]);

const decodeSidecarReply = Schema.decodeUnknownEffect(
  Schema.fromJsonString(sidecarReplySchema),
);

const mapReply = (
  reply: typeof sidecarReplySchema.Type,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> => {
  if (!reply.ok) {
    const code = reply.code ?? "unknown";
    const message =
      reply.error ?? "The maia-screen sidecar rejected the request.";
    return code === "invalid_size" || code === "response_too_large"
      ? Effect.fail(makeNodeRuntimeError("frame_invalid", message, false))
      : Effect.fail(transport(message, code !== "invalid_request"));
  }
  if (!expectSnapshot) {
    return Effect.sync((): ScreenSidecarSnapshot | undefined => undefined);
  }
  return "rows" in reply
    ? Effect.succeed({
        altScreen: reply.altScreen,
        cols: reply.cols,
        cursor: reply.cursor,
        rows: reply.rows,
        rowsCount: reply.rowsCount,
        title: reply.title,
      })
    : Effect.fail(transport("The maia-screen snapshot reply was malformed."));
};

const parseReply = (
  raw: string,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> =>
  decodeSidecarReply(raw).pipe(
    Effect.mapError(() =>
      transport("The maia-screen sidecar returned malformed JSON."),
    ),
    Effect.flatMap((reply) => mapReply(reply, expectSnapshot)),
  );

const takeReply = (replies: Queue.Queue<LineOutcome>) =>
  Queue.take(replies).pipe(
    Effect.timeoutOrElse({
      duration: SCREEN_RPC_TIMEOUT_MS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The maia-screen sidecar did not respond within 5 seconds.",
            true,
          ),
        ),
    }),
    Effect.flatMap((outcome) => {
      if (outcome.kind === "overflow") {
        return Effect.fail(
          makeNodeRuntimeError(
            "frame_invalid",
            "Screen reply exceeded 768 KiB.",
            false,
          ),
        );
      }
      return outcome.kind === "eof"
        ? Effect.fail(transport("The maia-screen sidecar exited unexpectedly."))
        : Effect.succeed(outcome.text);
    }),
  );

export const sendSidecarRequest = (
  stdin: Queue.Queue<Uint8Array, Cause.Done>,
  replies: Queue.Queue<LineOutcome>,
  request: ScreenSidecarRequest,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> => {
  const payload = encoder.encode(`${JSON.stringify(request)}\n`);
  if (payload.byteLength > MAX_SCREEN_REQUEST_BYTES + 1) {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_invalid",
        "Screen request exceeds 512 KiB.",
        false,
      ),
    );
  }
  return Queue.offer(stdin, payload).pipe(
    Effect.mapError(() => transport("The maia-screen stdin stream is closed.")),
    Effect.andThen(takeReply(replies)),
    Effect.flatMap((text) => parseReply(text, request.op === "snapshot")),
  );
};

export const pumpStdout = (
  stdout: Stream.Stream<Uint8Array, unknown>,
  replies: Queue.Queue<LineOutcome>,
) =>
  Effect.suspend(() => {
    const buffer: LineBuffer = { failed: false, parts: [], total: 0 };
    return stdout.pipe(
      Stream.runForEach((chunk) =>
        consumeChunk(buffer, replies, { chunk, start: 0 }),
      ),
      Effect.catch(() => Effect.void),
      Effect.ensuring(Queue.offer(replies, { kind: "eof" })),
    );
  });
