import assert from "node:assert/strict";
import test from "node:test";

import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import {
  decodeClientFrame,
  decodeServerFrame,
  encodeFrame,
  failureRemoteError,
  type FrameLine,
  splitFrameLines,
} from "./bridge-frame.js";

const bytes = (text: string) => new TextEncoder().encode(text);

const lines = (chunks: readonly Uint8Array[], maximum = 64) =>
  Effect.runPromise(
    Stream.fromIterable(chunks).pipe(
      splitFrameLines(maximum),
      Stream.runCollect,
      Effect.map((batches): readonly FrameLine[] => batches.flat()),
    ),
  );

void test("frame lines join across chunks and keep empty lines", async () => {
  assert.deepEqual(
    await lines([bytes("ab"), bytes("c\n\nd"), bytes("e\nfg")]),
    [
      { _tag: "Line", text: "abc" },
      { _tag: "Line", text: "" },
      { _tag: "Line", text: "de" },
    ],
  );
});

void test("frame lines split a chunk of many lines without recursion", async () => {
  const result = await lines([bytes("\n".repeat(200_000))]);
  assert.equal(result.length, 200_000);
});

void test("frame lines end with Overflow instead of buffering past the bound", async () => {
  assert.deepEqual(
    await lines([bytes("x".repeat(40)), bytes("y".repeat(40)), bytes("\nz\n")]),
    [{ _tag: "Overflow" }],
  );
});

void test("frame lines mark invalid UTF-8 and keep a split multibyte character", async () => {
  const euro = bytes("€\n");
  assert.deepEqual(
    await lines([
      euro.subarray(0, 1),
      euro.subarray(1),
      new Uint8Array([255, 10]),
    ]),
    [{ _tag: "Line", text: "€" }, { _tag: "Invalid" }],
  );
});

void test("a request frame round-trips and keeps the envelope's fields", () => {
  const envelope = {
    kind: "request",
    messageId: "m1",
    payload: { method: "node.status" },
    protocolVersion: "x",
  };
  const line = encodeFrame({ envelope, type: "request" });
  assert.ok(line.endsWith("\n"));
  assert.deepEqual(decodeClientFrame(line.trim()), {
    envelope,
    type: "request",
  });
});

void test("a malformed request frame decodes to nothing", () => {
  assert.deepEqual(
    [
      "not json",
      JSON.stringify({ envelope: {}, type: "request" }),
      JSON.stringify({ envelope: { messageId: "" }, type: "request" }),
      JSON.stringify({
        envelope: { messageId: "x".repeat(300) },
        type: "request",
      }),
      JSON.stringify({ type: "response" }),
      JSON.stringify({
        envelope: { messageId: "m1" },
        extra: true,
        type: "request",
      }),
    ].map((line) => decodeClientFrame(line)),
    [undefined, undefined, undefined, undefined, undefined, undefined],
  );
});

void test("each server frame decodes and a foreign protocol does not", () => {
  assert.equal(
    decodeServerFrame(
      JSON.stringify({
        message: "no Node",
        protocol: "maia.node.stdio/v1",
        reason: "node_unavailable",
        type: "unavailable",
      }),
    )?.type,
    "unavailable",
  );
  assert.deepEqual(
    decodeServerFrame(
      JSON.stringify({
        code: "saturated",
        message: "busy",
        messageId: "m1",
        type: "failure",
      }),
    ),
    { code: "saturated", message: "busy", messageId: "m1", type: "failure" },
  );
  assert.equal(
    decodeServerFrame(
      JSON.stringify({
        protocol: "other/v1",
        status: {},
        type: "ready",
        version: "1",
      }),
    ),
    undefined,
  );
});

void test("a failure frame keeps the remote Node's saturation kind and host resource", () => {
  const remoteError = {
    code: "saturated",
    message: "The local Maia node is saturated.",
    retryable: true,
    saturation: "admission",
  } as const;
  const failure = (value: Record<string, unknown>) => {
    const frame = decodeServerFrame(
      encodeFrame({
        code: "saturated",
        message: "busy",
        messageId: "m1",
        remoteError: value,
        type: "failure",
      }).trim(),
    );
    assert.equal(frame?.type, "failure");
    return frame?.type === "failure" ? failureRemoteError(frame) : undefined;
  };
  assert.deepEqual(failure(remoteError), remoteError);
  assert.deepEqual(failure({ ...remoteError, saturation: "account" }), {
    ...remoteError,
    saturation: "account",
  });
  const host = { ...remoteError, resource: "disk", saturation: "host" };
  assert.deepEqual(failure(host), host);
  assert.equal(failure({ ...remoteError, retryable: "yes" }), undefined);
  assert.equal(failure({ ...remoteError, saturation: "disk" }), undefined);
  assert.equal(failure({ ...remoteError, resource: "disk" }), undefined);
});
