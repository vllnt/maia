import { Effect, Queue } from "effect";
import { describe, expect, it } from "vitest";

import {
  consumeChunk,
  type LineBuffer,
  type LineOutcome,
} from "./line-buffer.js";
import { MAX_SCREEN_REPLY_BYTES } from "./protocol.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const feed = (chunks: readonly Uint8Array[], outcomes: number) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const replies = yield* Queue.unbounded<LineOutcome>();
      const buffer: LineBuffer = { failed: false, parts: [], total: 0 };
      yield* Effect.forEach(
        chunks,
        (chunk) => consumeChunk(buffer, replies, { chunk, start: 0 }),
        { discard: true },
      );
      return yield* Effect.forEach(Array.from({ length: outcomes }), () =>
        Queue.take(replies),
      );
    }),
  );

describe("consumeChunk", () => {
  it("offers one line per newline and drops empty lines", async () => {
    expect(await feed([bytes("one\ntwo\n\n")], 2)).toEqual([
      { kind: "line", text: "one" },
      { kind: "line", text: "two" },
    ]);
  });

  it("joins a line that arrives in two chunks", async () => {
    expect(await feed([bytes("al"), bytes("pha\n")], 1)).toEqual([
      { kind: "line", text: "alpha" },
    ]);
  });

  it("reports an overflow once and ignores later chunks", async () => {
    const oversized = new Uint8Array(MAX_SCREEN_REPLY_BYTES + 1);
    expect(await feed([oversized, bytes("late\n")], 1)).toEqual([
      { kind: "overflow" },
    ]);
  });
});
