import { MAX_NODE_API_BODY_BYTES } from "@maiaos/protocol";
import { Option, Schema, Stream } from "effect";

/**
 * The SSH stdio bridge carries the Node API's own request and response
 * envelopes, one JSON object per line, between a local client and
 * `maia-node bridge` on the Node's host. The bridge adds a ready handshake
 * and transport failures and never rewrites an envelope.
 */
export const BRIDGE_PROTOCOL = "maia.node.stdio/v1";

/** One envelope plus the frame wrapper. */
export const MAX_BRIDGE_FRAME_BYTES = MAX_NODE_API_BODY_BYTES + 64 * 1024;

/** The same admission limit as the loopback HTTP transport behind it. */
export const MAX_BRIDGE_IN_FLIGHT = 8;

const messageIdSchema = Schema.String.check(Schema.isBetweenLength(1, 256));
const objectSchema = Schema.Record(Schema.String, Schema.Unknown);

const envelopeWith = (field: "correlationId" | "messageId") =>
  objectSchema.check(
    Schema.makeFilter(
      (value) => {
        const identifier = value[field];
        return (
          typeof identifier === "string" &&
          identifier.length > 0 &&
          identifier.length <= 256
        );
      },
      { expected: `an envelope with a ${field}` },
    ),
  );

export const bridgeRequestFrameSchema = Schema.Struct({
  envelope: envelopeWith("messageId"),
  type: Schema.Literal("request"),
});

export const bridgeReadyFrameSchema = Schema.Struct({
  protocol: Schema.Literal(BRIDGE_PROTOCOL),
  status: objectSchema,
  type: Schema.Literal("ready"),
  version: Schema.String.check(Schema.isBetweenLength(1, 64)),
});

export const bridgeUnavailableFrameSchema = Schema.Struct({
  message: Schema.String.check(Schema.isMaxLength(1024)),
  protocol: Schema.Literal(BRIDGE_PROTOCOL),
  reason: Schema.Literals(["credential_unavailable", "node_unavailable"]),
  type: Schema.Literal("unavailable"),
});

export const bridgeResponseFrameSchema = Schema.Struct({
  envelope: envelopeWith("correlationId"),
  type: Schema.Literal("response"),
});

export const bridgeFailureFrameSchema = Schema.Struct({
  code: Schema.String.check(Schema.isPattern(/^[a-z][a-z_]{0,63}$/u)),
  message: Schema.String.check(Schema.isMaxLength(1024)),
  messageId: messageIdSchema,
  remoteError: Schema.optional(objectSchema),
  type: Schema.Literal("failure"),
});

export const bridgeServerFrameSchema = Schema.Union([
  bridgeReadyFrameSchema,
  bridgeUnavailableFrameSchema,
  bridgeResponseFrameSchema,
  bridgeFailureFrameSchema,
]);

export type BridgeRequestFrame = typeof bridgeRequestFrameSchema.Type;
export type BridgeServerFrame = typeof bridgeServerFrameSchema.Type;

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(bridgeRequestFrameSchema),
);
const decodeServer = Schema.decodeUnknownOption(
  Schema.fromJsonString(bridgeServerFrameSchema),
);

export const decodeRequestFrame = (
  line: string,
): BridgeRequestFrame | undefined => Option.getOrUndefined(decodeRequest(line));

export const decodeServerFrame = (
  line: string,
): BridgeServerFrame | undefined => Option.getOrUndefined(decodeServer(line));

/** One frame as a line; the envelope keeps the bytes the peer sent. */
export const encodeFrame = (
  frame: BridgeRequestFrame | BridgeServerFrame,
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
