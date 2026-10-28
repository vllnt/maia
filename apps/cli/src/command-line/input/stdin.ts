import { Buffer } from "node:buffer";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

import { CliArgumentError } from "./arguments.js";

export type BoundedStdinRequest = {
  readonly label: string;
  readonly maxBytes: number;
  readonly maxChunks: number;
};

/** One read's accumulator: chunks append in place, so collection stays linear. */
type CollectedStdin = {
  bytes: number;
  readonly chunks: Buffer[];
};

const collectChunk = (
  request: BoundedStdinRequest,
  collected: CollectedStdin,
  chunk: string | Uint8Array,
): Effect.Effect<CollectedStdin, CliArgumentError> => {
  const buffer = Buffer.from(chunk);
  const bytes = collected.bytes + buffer.byteLength;
  if (bytes > request.maxBytes || collected.chunks.length >= request.maxChunks)
    return Effect.fail(
      new CliArgumentError(
        `Standard input exceeds the bounded ${request.label} limit.`,
      ),
    );
  collected.bytes = bytes;
  collected.chunks.push(buffer);
  return Effect.succeed(collected);
};

const decodeUtf8 = (collected: CollectedStdin) =>
  Effect.try({
    catch: () =>
      new CliArgumentError("Standard input must contain valid UTF-8."),
    try: () =>
      new TextDecoder("utf-8", { fatal: true }).decode(
        Buffer.concat(collected.chunks, collected.bytes),
      ),
  });

/**
 * The Stream module loads with the first read. This scope is on the startup
 * path, and evaluating Stream there would cost every invocation about 13 ms.
 */
const loadStreamFold = () => import("./stdin-stream.js");

/**
 * Reads standard input to its end within a byte and chunk bound; reading
 * stops at the first chunk past the bound. A failure of the input stream is a
 * defect, not a usage error.
 */
export const readBoundedStdin = (
  input: Stream.Stream<string | Uint8Array, unknown>,
  request: BoundedStdinRequest,
): Effect.Effect<string, CliArgumentError> =>
  Effect.promise(loadStreamFold).pipe(
    Effect.flatMap(({ foldStream }) =>
      foldStream(
        input,
        (): CollectedStdin => ({ bytes: 0, chunks: [] }),
        (collected, chunk) => collectChunk(request, collected, chunk),
      ),
    ),
    Effect.flatMap(decodeUtf8),
  );

/** Standard input read once, served again within each later read's own bounds. */
export const replayStdin =
  (text: string) =>
  (request: BoundedStdinRequest): Effect.Effect<string, CliArgumentError> =>
    Effect.as(collectChunk(request, { bytes: 0, chunks: [] }, text), text);

/**
 * A command's own stdin failure: any failure of the read, a stream error
 * included, becomes `recover(error)`; interruption stays interruption.
 */
export const recoverStdin = <TError>(
  read: Effect.Effect<string, CliArgumentError>,
  recover: (error: unknown) => TError,
): Effect.Effect<string, TError> =>
  read.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.fail(recover(Cause.squash(cause))),
    ),
  );
