import { Effect, Queue } from "effect";

import { MAX_SCREEN_REPLY_BYTES } from "./protocol.js";
import { decoder } from "./wire.js";

export type LineOutcome =
  | { readonly kind: "eof" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "overflow" };

export type LineBuffer = {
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

export const consumeChunk = (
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
