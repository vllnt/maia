import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { launchPayload } from "../testing/launch.js";

import {
  concatBytes,
  encodeFrame,
  FrameError,
  frameHeaderBytes,
  messageType,
  splitFrames,
} from "./frame.js";

const nonce = new Uint8Array(32).fill(7);

describe("frame", () => {
  it("writes the 48-byte header the native host reads", () => {
    const bytes = encodeFrame({
      nonce,
      payload: Uint8Array.of(1, 2, 3),
      type: messageType.launch,
    });
    expect(new TextDecoder().decode(bytes.subarray(0, 8))).toBe("MAIAPH03");
    expect([...bytes.subarray(8, 16)]).toStrictEqual([0, 3, 0, 1, 0, 0, 0, 3]);
    expect(bytes.byteLength).toBe(frameHeaderBytes + 3);
  });

  it("splits whole frames and keeps a partial one", () => {
    const first = encodeFrame({ nonce, payload: Uint8Array.of(9), type: 2 });
    const second = encodeFrame({
      nonce,
      payload: Uint8Array.of(8, 8),
      type: 5,
    });
    const joined = Uint8Array.from([...first, ...second.subarray(0, 49)]);
    const split = splitFrames(joined);
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    expect(split.frames.map(({ type }) => type)).toStrictEqual([2]);
    expect([...(split.frames[0]?.payload ?? [])]).toStrictEqual([9]);
    expect(split.rest.byteLength).toBe(49);
  });

  it("fails a frame with the wrong magic or version", () => {
    const bytes = encodeFrame({ nonce, payload: new Uint8Array(0), type: 1 });
    bytes[9] = 2;
    expect(splitFrames(bytes)).toStrictEqual({
      error: new FrameError({ reason: "frameInvalid" }),
      ok: false,
    });
  });
});

// The native gate's fixed input (scripts/quality/native-gate/native-outcome.mjs): a
// LAUNCH the host prepares, then a second LAUNCH out of order, which fails
// the connection. Neither reads a clock, so Node and the executable print the
// same bytes.
describe("the native gate's fixed input", () => {
  it("is two LAUNCH frames for /bin/true", () => {
    const launch = encodeFrame({
      nonce,
      payload: launchPayload("/bin/true", ["true"]),
      type: messageType.launch,
    });
    const fixture = readFileSync(
      new URL("../../fixtures/outcome/stdin.bin", import.meta.url),
    );
    expect([...fixture]).toStrictEqual([...concatBytes(launch, launch)]);
  });
});
