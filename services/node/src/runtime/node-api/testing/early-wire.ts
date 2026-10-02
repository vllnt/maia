import { nodeApiObservationFrameSchema } from "@maiaos/protocol";
import { expect } from "vitest";

type EarlyWireFrame = { readonly opcode: number; readonly payload: Buffer };

// This bounded fixture uses short masked client frames, not a product codec.
export const earlyClientFrame = (payload: Buffer, opcode = 1): Buffer => {
  if (payload.byteLength > 4096)
    throw new Error("Early input exceeds the fixture cap.");
  const extended = payload.byteLength >= 126;
  const header = Buffer.alloc(extended ? 8 : 6);
  header[0] = 128 + opcode;
  header[1] = extended ? 254 : 128 + payload.byteLength;
  if (extended) header.writeUInt16BE(payload.byteLength, 2);
  const mask = Buffer.from([1, 2, 3, 4]);
  mask.copy(header, header.length - 4);
  return Buffer.concat([
    header,
    payload.map((byte, index) => byte ^ (mask[index % 4] ?? 0)),
  ]);
};

export const earlyServerFrames = (
  bytes: Buffer,
  offset: number,
  frames: readonly EarlyWireFrame[] = [],
): readonly EarlyWireFrame[] | undefined => {
  if (offset === bytes.length) return frames;
  if (frames.length >= 8) throw new Error("Too many early response frames.");
  const first = bytes[offset];
  const size = bytes[offset + 1];
  if (first === undefined || size === undefined) return;
  if (![129, 136, 138].includes(first) || size > 126)
    throw new Error("Unexpected early response framing.");
  const headerBytes = size === 126 ? 4 : 2;
  if (bytes.length - offset < headerBytes) return;
  const payloadBytes = size === 126 ? bytes.readUInt16BE(offset + 2) : size;
  const end = offset + headerBytes + payloadBytes;
  if (bytes.length < end) return;
  return earlyServerFrames(bytes, end, [
    ...frames,
    {
      opcode: first - 128,
      payload: bytes.subarray(offset + headerBytes, end),
    },
  ]);
};

export const decodeEarlyResponse = (bytes: Buffer) => {
  const boundary = bytes.indexOf("\r\n\r\n");
  expect(boundary).toBeGreaterThan(0);
  expect(bytes.subarray(0, boundary).toString()).toMatch(/^HTTP\/1\.1 101 /u);
  const frames = earlyServerFrames(bytes, boundary + 4);
  if (frames === undefined) throw new Error("Incomplete early response.");
  const close = frames.at(-1);
  if (close?.opcode !== 8 || close.payload.byteLength < 2)
    throw new Error("Missing early close response.");
  return {
    code: close.payload.readUInt16BE(0),
    data: frames
      .filter(({ opcode }) => opcode === 1)
      .map(({ payload }) =>
        nodeApiObservationFrameSchema.parse(JSON.parse(payload.toString())),
      ),
    pongs: frames
      .filter(({ opcode }) => opcode === 10)
      .map(({ payload }) => payload.toString()),
    reason: close.payload.subarray(2).toString(),
  };
};
