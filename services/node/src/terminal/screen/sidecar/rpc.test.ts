import { Effect, Queue, Stream } from "effect";
import { describe, expect, it } from "vitest";

import { MAX_SCREEN_REPLY_BYTES } from "./contract.js";
import { type LineOutcome, pumpStdout } from "./rpc.js";

const encoder = new TextEncoder();

const pump = (chunks: readonly Uint8Array[]): Promise<LineOutcome[]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const replies = yield* Queue.unbounded<LineOutcome>();
      yield* pumpStdout(Stream.fromIterable(chunks), replies);
      return yield* Queue.clear(replies);
    }),
  );

describe("sidecar stdout framing", () => {
  it("joins a line split across chunks and ends with eof", async () => {
    const outcomes = await pump([
      encoder.encode('{"ok":'),
      encoder.encode("true}\nnext\n"),
    ]);
    expect(outcomes).toEqual([
      { kind: "line", text: '{"ok":true}' },
      { kind: "line", text: "next" },
      { kind: "eof" },
    ]);
  });

  it("skips empty lines", async () => {
    const outcomes = await pump([encoder.encode("\n\nreply\n")]);
    expect(outcomes).toEqual([
      { kind: "line", text: "reply" },
      { kind: "eof" },
    ]);
  });

  it("reports one overflow for a frame past the reply limit", async () => {
    const outcomes = await pump([
      new Uint8Array(MAX_SCREEN_REPLY_BYTES),
      new Uint8Array(1),
      encoder.encode("\nlater\n"),
    ]);
    expect(outcomes).toEqual([{ kind: "overflow" }, { kind: "eof" }]);
  });
});
