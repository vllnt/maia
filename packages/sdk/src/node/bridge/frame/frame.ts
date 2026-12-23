import { Buffer } from "node:buffer";

import {
  type BridgeClientFrame,
  bridgeClientFrameSchema,
  type BridgeServerFrame,
  bridgeServerFrameSchema,
  type ProtocolError,
  protocolErrorSchema,
} from "@maiaos/protocol";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown),
);
const parseJson = (line: string): unknown =>
  Option.getOrUndefined(decodeJson(line));

/** A request, subscribe or unsubscribe frame, or undefined for anything else. */
export const decodeClientFrame = (
  line: string,
): BridgeClientFrame | undefined => {
  const parsed = bridgeClientFrameSchema.safeParse(parseJson(line));
  return parsed.success ? parsed.data : undefined;
};

/** A server frame, or undefined for anything else. */
export const decodeServerFrame = (
  line: string,
): BridgeServerFrame | undefined => {
  const parsed = bridgeServerFrameSchema.safeParse(parseJson(line));
  return parsed.success ? parsed.data : undefined;
};

/**
 * The remote Node's protocol error a failure frame carries, `saturation`
 * included, or undefined when it carries none or a malformed one.
 */
export const failureRemoteError = (
  frame: Extract<BridgeServerFrame, { readonly type: "failure" }>,
): ProtocolError | undefined => {
  const parsed = protocolErrorSchema.safeParse(frame.remoteError);
  return parsed.success ? parsed.data : undefined;
};

/** One frame as a line; the envelope keeps the bytes the peer sent. */
export const encodeFrame = (
  frame: BridgeClientFrame | BridgeServerFrame,
): string => `${JSON.stringify(frame)}\n`;

export type FrameLine =
  | { readonly _tag: "Invalid" }
  | { readonly _tag: "Line"; readonly text: string }
  | { readonly _tag: "Overflow" };

type LineState = {
  readonly bytes: number;
  readonly chunks: readonly Uint8Array[];
  readonly stopped: boolean;
};

const NEWLINE = 10;
const STOPPED: LineState = { bytes: 0, chunks: [], stopped: true };
const EMPTY: LineState = { bytes: 0, chunks: [], stopped: false };
const utf8 = new TextDecoder("utf-8", { fatal: true });

const decodeLine = (chunks: readonly Uint8Array[]): FrameLine => {
  try {
    return { _tag: "Line", text: utf8.decode(Buffer.concat(chunks)) };
  } catch {
    return { _tag: "Invalid" };
  }
};

type Piece = { readonly bytes: Uint8Array; readonly prefix: LineState };

/** Byte-exact pieces between newlines; latin1 maps each byte to one unit. */
const piecesOf = (chunk: Uint8Array, state: LineState): readonly Piece[] =>
  Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    .toString("latin1")
    .split(String.fromCodePoint(NEWLINE))
    .map((segment, index) => ({
      bytes: Buffer.from(segment, "latin1"),
      prefix: index === 0 ? state : EMPTY,
    }));

const tooLong = (piece: Piece, maximumBytes: number): boolean =>
  piece.prefix.bytes + piece.bytes.byteLength > maximumBytes;

const pending = (piece: Piece): LineState => ({
  bytes: piece.prefix.bytes + piece.bytes.byteLength,
  chunks:
    piece.bytes.byteLength === 0
      ? piece.prefix.chunks
      : [...piece.prefix.chunks, piece.bytes],
  stopped: false,
});

/** Cuts every complete line out of `chunk` and keeps the partial tail. */
const splitChunk = (
  state: LineState,
  chunk: Uint8Array,
  maximumBytes: number,
): readonly [LineState, readonly FrameLine[]] => {
  const pieces = piecesOf(chunk, state);
  const overflow = pieces.findIndex((piece) => tooLong(piece, maximumBytes));
  const complete = pieces.slice(0, -1);
  const lines = complete
    .slice(0, overflow < 0 ? complete.length : overflow)
    .map((piece) => decodeLine([...piece.prefix.chunks, piece.bytes]));
  if (overflow >= 0) return [STOPPED, [...lines, { _tag: "Overflow" }]];
  const remainder = pieces.at(-1) ?? { bytes: new Uint8Array(), prefix: state };
  return [pending(remainder), lines];
};

const batch = (
  state: LineState,
  chunk: Uint8Array,
  maximumBytes: number,
): readonly [LineState, readonly (readonly FrameLine[])[]] => {
  if (state.stopped) return [state, []];
  const [next, lines] = splitChunk(state, chunk, maximumBytes);
  return [next, lines.length === 0 ? [] : [lines]];
};

/**
 * Splits a byte stream into UTF-8 lines of at most `maximumBytes`, one
 * batch per input chunk, so a chunk of short lines stays one element.
 * A longer line ends the output with `Overflow` instead of buffering without
 * bound; a partial line at the end of input never becomes a frame.
 */
export const splitFrameLines =
  (maximumBytes: number) =>
  <TError, TContext>(
    stream: Stream.Stream<Uint8Array, TError, TContext>,
  ): Stream.Stream<readonly FrameLine[], TError, TContext> =>
    stream.pipe(
      Stream.mapAccum(
        (): LineState => EMPTY,
        (state: LineState, chunk: Uint8Array) =>
          batch(state, chunk, maximumBytes),
      ),
    );
