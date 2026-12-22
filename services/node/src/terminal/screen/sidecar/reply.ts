import { Effect, Queue, Schema } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import type { LineOutcome } from "./line-buffer.js";
import {
  SCREEN_RPC_TIMEOUT_MS,
  type ScreenSidecarSnapshot,
} from "./protocol.js";
import { transport } from "./wire.js";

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

export const parseReply = (
  raw: string,
  expectSnapshot: boolean,
): Effect.Effect<ScreenSidecarSnapshot | undefined, NodeRuntimeError> =>
  decodeSidecarReply(raw).pipe(
    Effect.mapError(() =>
      transport("The maia-screen sidecar returned malformed JSON."),
    ),
    Effect.flatMap((reply) => mapReply(reply, expectSnapshot)),
  );

export const takeReply = (replies: Queue.Queue<LineOutcome>) =>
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
