import assert from "node:assert/strict";

import {
  LOCAL_NODE_FRAME_HEADER_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "@maiaos/protocol";
import { test } from "vitest";

import { NodeRuntimeError } from "./errors.js";
import { decodeSingleFrame, encodeFrame } from "./framing.js";

test("round-trips one length-prefixed JSON frame", () => {
  const frame = encodeFrame({ method: "node.status" });

  assert.equal(decodeSingleFrame(frame.subarray(0, 3)).state, "incomplete");
  assert.deepEqual(decodeSingleFrame(frame), {
    state: "complete",
    value: { method: "node.status" },
  });
});

test("rejects oversized, malformed UTF-8, and trailing frames", () => {
  const oversized = Buffer.alloc(LOCAL_NODE_FRAME_HEADER_BYTES);
  oversized.writeUInt32BE(MAX_LOCAL_NODE_FRAME_BYTES + 1, 0);
  assert.throws(
    () => decodeSingleFrame(oversized),
    (error) =>
      error instanceof NodeRuntimeError && error.code === "frame_too_large",
  );

  const malformedUtf8 = Buffer.from([0, 0, 0, 2, 195, 40]);
  assert.throws(
    () => decodeSingleFrame(malformedUtf8),
    (error) =>
      error instanceof NodeRuntimeError && error.code === "frame_invalid",
  );

  const withTrailingByte = Buffer.concat([
    encodeFrame({ ok: true }),
    Buffer.of(0),
  ]);
  assert.throws(() => decodeSingleFrame(withTrailingByte), NodeRuntimeError);
});

test("rejects an oversized response before allocating its frame", () => {
  assert.throws(
    () => encodeFrame({ value: "x".repeat(MAX_LOCAL_NODE_FRAME_BYTES) }),
    (error) =>
      error instanceof NodeRuntimeError && error.code === "frame_too_large",
  );
});
