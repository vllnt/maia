import { describe, expect, it } from "vitest";

import {
  PROCESS_HOST_FRAME_HEADER_BYTES,
  PROCESS_HOST_MAX_PAYLOAD_BYTES,
  PROCESS_HOST_NONCE_BYTES,
  PROCESS_HOST_PROTOCOL_MAGIC,
  PROCESS_HOST_PROTOCOL_VERSION,
  processHostMessageType,
} from "./contract.js";
import {
  decodeOwnedProcessHostFrame,
  decodeOwnedProcessHostFrameOfType,
  decodeProcessHostFrame,
  encodeProcessHostFrame,
} from "./frame.js";

const nonce = Buffer.alloc(PROCESS_HOST_NONCE_BYTES, 5);
const payload = Buffer.from("wire payload");

const encodeLaunch = (body: Uint8Array = payload): Buffer =>
  encodeProcessHostFrame({
    nonce,
    payload: body,
    type: processHostMessageType.launch,
  });

const expectReason = (run: () => unknown, reason: string): void => {
  expect(run).toThrow(
    expect.objectContaining({ name: "ProcessHostProtocolError", reason }),
  );
};

describe("process-host frame wire format", () => {
  it("writes the magic, version, type, length and nonce before the payload", () => {
    const encoded = encodeLaunch();

    expect(encoded.byteLength).toBe(
      PROCESS_HOST_FRAME_HEADER_BYTES + payload.byteLength,
    );
    expect(encoded.subarray(0, 8)).toEqual(PROCESS_HOST_PROTOCOL_MAGIC);
    expect(encoded.readUInt16BE(8)).toBe(PROCESS_HOST_PROTOCOL_VERSION);
    expect(encoded.readUInt16BE(10)).toBe(processHostMessageType.launch);
    expect(encoded.readUInt32BE(12)).toBe(payload.byteLength);
    expect(encoded.subarray(16, PROCESS_HOST_FRAME_HEADER_BYTES)).toEqual(
      nonce,
    );
  });

  it("decodes what it encodes, with and without owning the buffer", () => {
    const encoded = encodeLaunch();

    [
      decodeProcessHostFrame(encoded),
      decodeOwnedProcessHostFrame(Buffer.from(encoded)),
      decodeOwnedProcessHostFrameOfType(
        Buffer.from(encoded),
        processHostMessageType.launch,
      ),
    ].forEach((frame) => {
      expect(frame.type).toBe(processHostMessageType.launch);
      expect(Buffer.from(frame.nonce)).toEqual(nonce);
      expect(Buffer.from(frame.payload)).toEqual(payload);
    });
  });

  it("accepts an empty payload and the largest payload", () => {
    expect(
      decodeProcessHostFrame(encodeLaunch(Buffer.alloc(0))).payload,
    ).toEqual(Buffer.alloc(0));
    expect(
      decodeProcessHostFrame(
        encodeLaunch(Buffer.alloc(PROCESS_HOST_MAX_PAYLOAD_BYTES)),
      ).payload.byteLength,
    ).toBe(PROCESS_HOST_MAX_PAYLOAD_BYTES);
  });

  it.each([
    {
      name: "a short nonce",
      reason: "message_invalid",
      run: () =>
        encodeProcessHostFrame({
          nonce: Buffer.alloc(PROCESS_HOST_NONCE_BYTES - 1),
          payload,
          type: processHostMessageType.launch,
        }),
    },
    {
      name: "a payload over the limit",
      reason: "message_invalid",
      run: () => encodeLaunch(Buffer.alloc(PROCESS_HOST_MAX_PAYLOAD_BYTES + 1)),
    },
  ])("refuses to encode $name", ({ reason, run }) => {
    expectReason(run, reason);
  });

  it.each([
    {
      bytes: () => encodeLaunch().subarray(0, 47),
      name: "input shorter than the header",
      reason: "frame_invalid",
    },
    {
      bytes: () => {
        const copy = Buffer.from(encodeLaunch());
        copy.writeUInt8(0, 0);
        return copy;
      },
      name: "a wrong magic",
      reason: "frame_invalid",
    },
    {
      bytes: () => {
        const copy = Buffer.from(encodeLaunch());
        copy.writeUInt16BE(PROCESS_HOST_PROTOCOL_VERSION + 1, 8);
        return copy;
      },
      name: "a wrong version",
      reason: "frame_invalid",
    },
    {
      bytes: () => {
        const copy = Buffer.from(encodeLaunch());
        copy.writeUInt16BE(32_767, 10);
        return copy;
      },
      name: "an unknown message type",
      reason: "frame_invalid",
    },
    {
      bytes: () => {
        const copy = Buffer.from(encodeLaunch());
        copy.writeUInt32BE(payload.byteLength + 1, 12);
        return copy;
      },
      name: "a length that disagrees with the input",
      reason: "frame_invalid",
    },
    {
      bytes: () =>
        Buffer.alloc(
          PROCESS_HOST_FRAME_HEADER_BYTES + PROCESS_HOST_MAX_PAYLOAD_BYTES + 1,
        ),
      name: "input over the largest frame",
      reason: "frame_limit",
    },
  ])("refuses to decode $name", ({ bytes, reason }) => {
    expectReason(() => decodeProcessHostFrame(bytes()), reason);
  });

  it("refuses a frame of another type when one type is expected", () => {
    expectReason(
      () =>
        decodeOwnedProcessHostFrameOfType(
          Buffer.from(encodeLaunch()),
          processHostMessageType.start,
        ),
      "frame_invalid",
    );
  });
});
