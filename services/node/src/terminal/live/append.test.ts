import { Buffer } from "node:buffer";

import { it } from "@effect/vitest";
import { MAX_TERMINAL_OUTPUT_CHUNK_BYTES } from "@maiaos/protocol";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";

import { makeLiveTerminalOutput } from "./output.js";
import {
  append,
  liveTerminal,
  page,
  readAfter,
  smallPolicy,
} from "./testing/output-fixture.js";

describe("live Terminal output buffer", () => {
  it.effect(
    "evicts the oldest chunks past the terminal byte bound and reports the gap",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_bytes");
        const output = yield* makeLiveTerminalOutput({
          ...smallPolicy,
          terminalBytes: 6,
        });
        yield* append(output, terminal.id, "aa\n");
        yield* append(output, terminal.id, "bb\n");
        yield* append(output, terminal.id, "cc\n");

        expect(yield* page(output, terminal, { after: "0" })).toEqual({
          gap: "2",
          head: "3",
          items: [
            { cursor: "2", text: "bb\n" },
            { cursor: "3", text: "cc\n" },
          ],
          next: undefined,
        });
        expect((yield* page(output, terminal, { after: "1" })).gap).toBe(
          undefined,
        );
        database.close();
      }),
  );

  it.effect("evicts the oldest chunks past the terminal line bound", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const terminal = liveTerminal(database, "terminal_output_lines");
      const output = yield* makeLiveTerminalOutput({
        ...smallPolicy,
        terminalLines: 3,
      });
      yield* append(output, terminal.id, "a\nb\n");
      yield* append(output, terminal.id, "c\n");
      yield* append(output, terminal.id, "d");
      expect((yield* page(output, terminal, { after: "0" })).items).toEqual([
        { cursor: "1", text: "a\nb\n" },
        { cursor: "2", text: "c\n" },
        { cursor: "3", text: "d" },
      ]);

      yield* append(output, terminal.id, "e\n");
      expect(yield* page(output, terminal, { after: "0" })).toMatchObject({
        gap: "2",
        items: [
          { cursor: "2", text: "c\n" },
          { cursor: "3", text: "d" },
          { cursor: "4", text: "e\n" },
        ],
      });
      database.close();
    }),
  );

  it.effect("evicts the oldest chunks past the terminal chunk bound", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const terminal = liveTerminal(database, "terminal_output_chunks");
      const output = yield* makeLiveTerminalOutput({
        ...smallPolicy,
        terminalChunks: 2,
      });
      yield* Effect.forEach(["a", "b", "c", "d", "e"], (text) =>
        append(output, terminal.id, text),
      );

      expect(yield* page(output, terminal, { after: "1" })).toEqual({
        gap: "4",
        head: "5",
        items: [
          { cursor: "4", text: "d" },
          { cursor: "5", text: "e" },
        ],
        next: undefined,
      });
      database.close();
    }),
  );

  it.effect("evicts the globally oldest bytes across terminals first", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const first = liveTerminal(database, "terminal_output_global_a");
      const second = liveTerminal(database, "terminal_output_global_b");
      const output = yield* makeLiveTerminalOutput({
        ...smallPolicy,
        globalBytes: 9,
      });
      yield* append(output, first.id, "a1\n");
      yield* append(output, second.id, "b1\n");
      yield* append(output, first.id, "a2\n");
      yield* append(output, second.id, "b2\n");

      expect(yield* page(output, first, { after: "0" })).toMatchObject({
        gap: "2",
        items: [{ cursor: "2", text: "a2\n" }],
      });
      expect(yield* page(output, second, { after: "0" })).toMatchObject({
        gap: undefined,
        items: [
          { cursor: "1", text: "b1\n" },
          { cursor: "2", text: "b2\n" },
        ],
      });

      yield* append(output, first.id, "a3a3a3\n");
      expect((yield* page(output, first, { after: "0" })).items).toEqual([
        { cursor: "3", text: "a3a3a3\n" },
      ]);
      expect(yield* page(output, second, { after: "0" })).toEqual({
        gap: "2",
        head: "2",
        items: [],
        next: undefined,
      });
      database.close();
    }),
  );

  it.effect("evicts the globally oldest chunks past the chunk count", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const first = liveTerminal(database, "terminal_output_count_a");
      const second = liveTerminal(database, "terminal_output_count_b");
      const output = yield* makeLiveTerminalOutput({
        ...smallPolicy,
        globalChunks: 3,
      });
      yield* append(output, first.id, "a");
      yield* append(output, second.id, "b");
      yield* append(output, first.id, "c");
      yield* append(output, second.id, "d");

      expect((yield* page(output, first, { after: "0" })).items).toEqual([
        { cursor: "2", text: "c" },
      ]);
      expect((yield* page(output, second, { after: "0" })).items).toEqual([
        { cursor: "1", text: "b" },
        { cursor: "2", text: "d" },
      ]);
      database.close();
    }),
  );

  it.effect(
    "splits output larger than the protocol chunk into exact chunks",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_split");
        const output = yield* makeLiveTerminalOutput();
        yield* output.append({
          bytes: Buffer.alloc(MAX_TERMINAL_OUTPUT_CHUNK_BYTES + 1, 97),
          generation: 1,
          terminalId: terminal.id,
        });
        yield* output.append({
          bytes: new Uint8Array(),
          generation: 1,
          terminalId: terminal.id,
        });

        const result = yield* readAfter(output, terminal, { after: "0" });
        expect(result.headChunkCursor).toBe("2");
        expect(
          result.items.map((chunk) =>
            "bytesBase64" in chunk
              ? Buffer.from(chunk.bytesBase64, "base64").byteLength
              : 0,
          ),
        ).toEqual([MAX_TERMINAL_OUTPUT_CHUNK_BYTES, 1]);
        database.close();
      }),
  );
});
