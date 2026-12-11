import { Data } from "effect";

/**
 * The process-host wire, version 3, as `services/node/native/process-host/
 * protocol.h` defines it: a 48-byte header (magic, version, type, payload
 * length, nonce) and a payload of at most 256 KiB, integers big-endian.
 */
export const frameHeaderBytes = 48;
export const nonceBytes = 32;
export const maximumPayloadBytes = 256 * 1024;
const protocolVersion = 3;
const magic = new TextEncoder().encode("MAIAPH03");

/**
 * The opcodes this prototype speaks. The ABI has 23: 12 Node requests
 * (0x0001 to 0x000C) and 11 host replies (0x8001 to 0x800B).
 */
export const messageType = {
  exit: 0x80_06,
  failed: 0x80_07,
  launch: 0x00_01,
  prepared: 0x80_01,
  start: 0x00_02,
  started: 0x80_02,
  stderrData: 0x80_04,
  stdoutData: 0x80_03,
  terminate: 0x00_05,
} as const;

export type Frame = {
  readonly nonce: Uint8Array;
  readonly payload: Uint8Array;
  readonly type: number;
};

export type FrameFailure =
  "frameInvalid" | "messageInvalid" | "platformUnsupported";

export class FrameError extends Data.TaggedError("FrameError")<{
  readonly reason: FrameFailure;
}> {}

/**
 * The whole frames at the front of a buffer and the bytes after them, or the
 * failure of a bad header. `ok` tells them apart: native code reads a field of
 * a union after a discriminant check, not an instanceof.
 */
export type FrameSplit =
  | { readonly error: FrameError; readonly ok: false }
  | {
      readonly frames: readonly Frame[];
      readonly ok: true;
      readonly rest: Uint8Array;
    };

export const encodeFrame = (frame: Frame): Uint8Array => {
  const bytes = new Uint8Array(frameHeaderBytes + frame.payload.byteLength);
  const view = new DataView(bytes.buffer);
  bytes.set(magic, 0);
  view.setUint16(8, protocolVersion);
  view.setUint16(10, frame.type);
  view.setUint32(12, frame.payload.byteLength);
  bytes.set(frame.nonce, 16);
  bytes.set(frame.payload, frameHeaderBytes);
  return bytes;
};

const validHeader = (view: DataView, length: number): boolean =>
  magic.every((byte, index) => view.getUint8(index) === byte) &&
  view.getUint16(8) === protocolVersion &&
  length <= maximumPayloadBytes;

const splitFrom = (
  buffer: Uint8Array,
  offset: number,
  frames: readonly Frame[],
): FrameSplit => {
  const done = { frames, ok: true as const, rest: buffer.slice(offset) };
  if (buffer.byteLength - offset < frameHeaderBytes) return done;
  const view = new DataView(
    buffer.buffer,
    buffer.byteOffset + offset,
    frameHeaderBytes,
  );
  const length = view.getUint32(12);
  if (!validHeader(view, length))
    return { error: new FrameError({ reason: "frameInvalid" }), ok: false };
  const end = offset + frameHeaderBytes + length;
  if (end > buffer.byteLength) return done;
  const frame = {
    nonce: buffer.slice(offset + 16, offset + frameHeaderBytes),
    payload: buffer.slice(offset + frameHeaderBytes, end),
    type: view.getUint16(10),
  };
  return splitFrom(buffer, end, [...frames, frame]);
};

/**
 * Splits the whole frames off the front of `buffer`; `rest` keeps a partial
 * frame for the next chunk. A bad header fails the connection.
 */
export const splitFrames = (buffer: Uint8Array): FrameSplit =>
  splitFrom(buffer, 0, []);

export const concatBytes = (
  left: Uint8Array,
  right: Uint8Array,
): Uint8Array => {
  const bytes = new Uint8Array(left.byteLength + right.byteLength);
  bytes.set(left, 0);
  bytes.set(right, left.byteLength);
  return bytes;
};
