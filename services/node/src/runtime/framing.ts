import {
  LOCAL_NODE_FRAME_HEADER_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "./errors.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export type DecodedFrame =
  | { readonly state: "complete"; readonly value: unknown }
  | { readonly state: "incomplete" };

export const encodeFrame = (value: unknown): Buffer => {
  const payload = Buffer.from(JSON.stringify(value), "utf8");
  if (payload.byteLength > MAX_LOCAL_NODE_FRAME_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The local IPC response exceeds the frame limit.",
    );
  }

  const frame = Buffer.allocUnsafe(
    LOCAL_NODE_FRAME_HEADER_BYTES + payload.byteLength,
  );
  frame.writeUInt32BE(payload.byteLength, 0);
  payload.copy(frame, LOCAL_NODE_FRAME_HEADER_BYTES);
  return frame;
};

const expectedFrameLength = (frame: Buffer): number => {
  const payloadLength = frame.readUInt32BE(0);
  if (payloadLength > MAX_LOCAL_NODE_FRAME_BYTES) {
    throw makeNodeRuntimeError(
      "frame_too_large",
      "The local IPC request exceeds the frame limit.",
    );
  }

  return LOCAL_NODE_FRAME_HEADER_BYTES + payloadLength;
};

const decodeJsonPayload = (frame: Buffer): unknown => {
  let json: string;
  try {
    json = utf8Decoder.decode(frame.subarray(LOCAL_NODE_FRAME_HEADER_BYTES));
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The local IPC request is not valid UTF-8.",
    );
  }

  try {
    return JSON.parse(json) as unknown;
  } catch {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "The local IPC request is not valid JSON.",
    );
  }
};

export const decodeSingleFrame = (frame: Buffer): DecodedFrame => {
  if (frame.byteLength < LOCAL_NODE_FRAME_HEADER_BYTES) {
    return { state: "incomplete" };
  }

  const expectedLength = expectedFrameLength(frame);
  if (frame.byteLength < expectedLength) return { state: "incomplete" };
  if (frame.byteLength !== expectedLength) {
    throw makeNodeRuntimeError(
      "frame_invalid",
      "A local IPC connection may contain only one request frame.",
    );
  }

  return { state: "complete", value: decodeJsonPayload(frame) };
};
