import { Effect, Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  decodeRequestFrame,
  decodeServerFrame,
  encodeFrame,
  type FrameLine,
  splitFrameLines,
} from "./frame.js";

const bytes = (text: string) => new TextEncoder().encode(text);

const lines = (chunks: readonly Uint8Array[], maximum = 64) =>
  Effect.runPromise(
    Stream.fromIterable(chunks).pipe(
      splitFrameLines(maximum),
      Stream.runCollect,
      Effect.map((batches): readonly FrameLine[] => batches.flat()),
    ),
  );

describe("frame lines", () => {
  it("joins lines split across chunks and keeps empty lines", async () => {
    expect(await lines([bytes("ab"), bytes("c\n\nd"), bytes("e\nfg")])).toEqual(
      [
        { _tag: "Line", text: "abc" },
        { _tag: "Line", text: "" },
        { _tag: "Line", text: "de" },
      ],
    );
  });

  it("splits a chunk of many lines without recursion", async () => {
    const result = await lines([bytes("\n".repeat(200_000))]);
    expect(result).toHaveLength(200_000);
  });

  it("ends with Overflow instead of buffering a line past its bound", async () => {
    expect(
      await lines([
        bytes("x".repeat(40)),
        bytes("y".repeat(40)),
        bytes("\nz\n"),
      ]),
    ).toEqual([{ _tag: "Overflow" }]);
  });

  it("marks invalid UTF-8 and keeps a split multibyte character", async () => {
    const euro = bytes("€\n");
    expect(
      await lines([
        euro.subarray(0, 1),
        euro.subarray(1),
        new Uint8Array([255, 10]),
      ]),
    ).toEqual([{ _tag: "Line", text: "€" }, { _tag: "Invalid" }]);
  });
});

describe("frames", () => {
  it("round-trips a request and keeps the envelope's fields", () => {
    const envelope = {
      kind: "request",
      messageId: "m1",
      payload: { method: "node.status" },
      protocolVersion: "x",
    };
    const line = encodeFrame({ envelope, type: "request" });
    expect(line.endsWith("\n")).toBe(true);
    expect(decodeRequestFrame(line.trim())).toEqual({
      envelope,
      type: "request",
    });
  });

  it.each([
    "not json",
    JSON.stringify({ envelope: {}, type: "request" }),
    JSON.stringify({ envelope: { messageId: "" }, type: "request" }),
    JSON.stringify({
      envelope: { messageId: "x".repeat(300) },
      type: "request",
    }),
    JSON.stringify({ type: "response" }),
  ])("refuses a malformed request %#", (line) => {
    expect(decodeRequestFrame(line)).toBeUndefined();
  });

  it("decodes each server frame and refuses a foreign protocol", () => {
    expect(
      decodeServerFrame(
        JSON.stringify({
          message: "no Node",
          protocol: "maia.node.stdio/v1",
          reason: "node_unavailable",
          type: "unavailable",
        }),
      ),
    ).toMatchObject({ type: "unavailable" });
    expect(
      decodeServerFrame(
        JSON.stringify({
          code: "saturated",
          message: "busy",
          messageId: "m1",
          type: "failure",
        }),
      ),
    ).toMatchObject({ code: "saturated", type: "failure" });
    expect(
      decodeServerFrame(
        JSON.stringify({
          protocol: "other/v1",
          status: {},
          type: "ready",
          version: "1",
        }),
      ),
    ).toBeUndefined();
  });
});
