import { Buffer } from "node:buffer";
import type { DatabaseSync } from "node:sqlite";

import { it } from "@effect/vitest";
import {
  MAX_TERMINAL_OUTPUT_CHUNK_BYTES,
  type Terminal,
} from "@maiaos/protocol";
import { Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../../testing/database/index.js";
import { seedRunningLiveTerminal } from "../../../testing/processes/index.js";
import {
  createTerminal,
  recoverLiveTerminalAuthorityAfterNodeRestart,
  showTerminal,
  terminalCreateRequestDigest,
} from "../../storage/index.js";

import {
  type LiveTerminalOutputPolicy,
  liveTerminalOutputPolicy,
  type LiveTerminalOutputService,
  makeLiveTerminalOutput,
} from "./output.js";

const liveTerminal = (database: DatabaseSync, terminalId: string): Terminal => {
  seedRunningLiveTerminal(database, terminalId);
  return showTerminal(database, terminalId).terminal;
};

const append = (
  output: LiveTerminalOutputService,
  terminalId: string,
  text: string,
) =>
  output.append({
    bytes: Buffer.from(text, "utf8"),
    generation: 1,
    terminalId,
  });

const readAfter = (
  output: LiveTerminalOutputService,
  terminal: Terminal,
  input: { readonly after: string; readonly limit?: number },
) =>
  output.read(terminal, {
    afterChunkCursor: input.after,
    limit: input.limit ?? 8,
    terminalId: terminal.id,
  });

/** A page as cursors and text, with the gap's oldest available cursor when lost. */
const page = (
  output: LiveTerminalOutputService,
  terminal: Terminal,
  input: { readonly after: string; readonly limit?: number },
) =>
  readAfter(output, terminal, input).pipe(
    Effect.map((result) => ({
      gap: result.gap?.oldestAvailableCursor,
      head: result.headChunkCursor,
      items: result.items.map((chunk) => ({
        cursor: chunk.cursor,
        text:
          "bytesBase64" in chunk
            ? Buffer.from(chunk.bytesBase64, "base64").toString("utf8")
            : "",
      })),
      next: result.nextChunkCursor,
    })),
  );

const smallPolicy: LiveTerminalOutputPolicy = {
  generationCursors: 100n,
  globalBytes: 100,
  globalChunks: 100,
  terminalBytes: 100,
  terminalChunks: 100,
  terminalLines: 100,
};

describe("live Terminal output buffer", () => {
  it.effect("pages output after a cursor with the head and next cursor", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const terminal = liveTerminal(database, "terminal_output_page");
      const output = yield* makeLiveTerminalOutput();
      yield* TestClock.adjust("1 second");
      yield* append(output, terminal.id, "one\n");
      yield* append(output, terminal.id, "two\n");
      yield* append(output, terminal.id, "three\n");

      const first = yield* readAfter(output, terminal, {
        after: "0",
        limit: 2,
      });
      expect(first).toMatchObject({
        headChunkCursor: "3",
        method: "terminal.read",
        nextChunkCursor: "2",
        terminalId: terminal.id,
      });
      expect(first.gap).toBeUndefined();
      expect(first.items[0]).toMatchObject({
        cursor: "1",
        generation: 1,
        recordedAt: "1970-01-01T00:00:01.000Z",
        schemaVersion: "maia.terminal-observer-event/v1alpha1",
      });
      expect(yield* page(output, terminal, { after: "2" })).toEqual({
        gap: undefined,
        head: "3",
        items: [{ cursor: "3", text: "three\n" }],
        next: undefined,
      });
      expect((yield* page(output, terminal, { after: "3" })).items).toEqual([]);
      database.close();
    }),
  );

  it.effect("rejects a cursor ahead of the head and invalid parameters", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const terminal = liveTerminal(database, "terminal_output_ahead");
      const output = yield* makeLiveTerminalOutput();
      yield* append(output, terminal.id, "one\n");

      expect(
        yield* Effect.flip(readAfter(output, terminal, { after: "2" })),
      ).toMatchObject({
        code: "storage_conflict",
        message:
          "The terminal chunk cursor is ahead of the terminal output head.",
      });
      expect(
        yield* Effect.flip(
          readAfter(output, terminal, { after: "0", limit: 9 }),
        ),
      ).toMatchObject({ code: "frame_invalid" });
      database.close();
    }),
  );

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

  it.effect(
    "gives each generation its own cursor range and fails closed past it",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_generations");
        const output = yield* makeLiveTerminalOutput({
          ...smallPolicy,
          generationCursors: 3n,
        });
        yield* append(output, terminal.id, "one");
        yield* append(output, terminal.id, "two");
        expect(
          yield* Effect.flip(append(output, terminal.id, "three")),
        ).toMatchObject({ code: "saturated" });
        yield* output.append({
          bytes: Buffer.from("next", "utf8"),
          generation: 2,
          terminalId: terminal.id,
        });

        const result = yield* readAfter(output, terminal, { after: "0" });
        expect(result.gap).toBeUndefined();
        expect(
          result.items.map((chunk) => [
            chunk.cursor,
            "generation" in chunk ? chunk.generation : 0,
          ]),
        ).toEqual([
          ["1", 1],
          ["2", 1],
          ["4", 2],
        ]);
        expect((yield* page(output, terminal, { after: "2" })).items).toEqual([
          { cursor: "4", text: "next" },
        ]);
        database.close();
      }),
  );

  it.effect(
    "reports output lost with a Node restart as a gap and never reuses its cursors",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_restart");
        const beforeScope = yield* Scope.make();
        const before = yield* makeLiveTerminalOutput(smallPolicy).pipe(
          Scope.provide(beforeScope),
        );
        yield* append(before, terminal.id, "before restart\n");
        yield* append(before, terminal.id, "more\n");
        expect((yield* page(before, terminal, { after: "0" })).head).toBe("2");
        yield* Scope.close(beforeScope, Exit.void);

        recoverLiveTerminalAuthorityAfterNodeRestart(
          database,
          "2026-08-12T02:00:00.000Z",
        );
        const restarted = showTerminal(database, terminal.id).terminal;
        const after = yield* makeLiveTerminalOutput(smallPolicy);
        expect(restarted).toMatchObject({
          chunkHead: "0",
          state: "disconnected",
        });
        expect(yield* page(after, restarted, { after: "2" })).toEqual({
          gap: "100",
          head: "100",
          items: [],
          next: undefined,
        });
        expect((yield* page(after, restarted, { after: "0" })).gap).toBe("100");
        expect((yield* page(after, restarted, { after: "100" })).gap).toBe(
          undefined,
        );

        yield* after.append({
          bytes: Buffer.from("generation two", "utf8"),
          generation: 2,
          terminalId: terminal.id,
        });
        expect(yield* page(after, restarted, { after: "2" })).toMatchObject({
          gap: "101",
          head: "101",
          items: [{ cursor: "101", text: "generation two" }],
        });
        expect((yield* page(after, restarted, { after: "100" })).gap).toBe(
          undefined,
        );
        database.close();
      }),
  );

  it.effect(
    "loses nothing for a generation this Node launched that printed nothing",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        seedRunningLiveTerminal(database, "terminal_output_silent");
        database
          .prepare(
            `UPDATE terminal_live_sessions
             SET state = 'exited', revision = 3, exit_code = 0,
               exit_observed_at = updated_at
             WHERE terminal_id = 'terminal_output_silent'`,
          )
          .run();
        const exited = showTerminal(
          database,
          "terminal_output_silent",
        ).terminal;
        const output = yield* makeLiveTerminalOutput(smallPolicy);
        expect((yield* page(output, exited, { after: "0" })).gap).toBe("100");

        yield* output.open(exited.id, 1, 0n);
        expect(yield* page(output, exited, { after: "0" })).toEqual({
          gap: undefined,
          head: "0",
          items: [],
          next: undefined,
        });
        database.close();
      }),
  );

  it.effect(
    "starts a Terminal taken back above the cursors an earlier Node issued and reports them lost",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_taken_back");
        const later = liveTerminal(database, "terminal_output_taken_later");
        const output = yield* makeLiveTerminalOutput(smallPolicy);
        yield* output.open(terminal.id, 1, 11n);

        expect(yield* page(output, terminal, { after: "11" })).toEqual({
          gap: undefined,
          head: "11",
          items: [],
          next: undefined,
        });
        expect(yield* page(output, terminal, { after: "7" })).toEqual({
          gap: "11",
          head: "11",
          items: [],
          next: undefined,
        });
        yield* append(output, terminal.id, "new\n");
        yield* append(output, terminal.id, "newer\n");
        const fresh = {
          head: "13",
          items: [
            { cursor: "12", text: "new\n" },
            { cursor: "13", text: "newer\n" },
          ],
          next: undefined,
        };
        expect(yield* page(output, terminal, { after: "0" })).toEqual({
          ...fresh,
          gap: "12",
        });
        expect(yield* page(output, terminal, { after: "7" })).toEqual({
          ...fresh,
          gap: "12",
        });
        expect(yield* page(output, terminal, { after: "11" })).toEqual({
          ...fresh,
          gap: undefined,
        });

        yield* output.open(later.id, 2, 5n);
        yield* output.append({
          bytes: Buffer.from("x", "utf8"),
          generation: 2,
          terminalId: later.id,
        });
        expect(yield* page(output, later, { after: "0" })).toEqual({
          gap: "106",
          head: "106",
          items: [{ cursor: "106", text: "x" }],
          next: undefined,
        });
        database.close();
      }),
  );

  it.effect(
    "gives the first chunks of a Terminal taken back the cursors an earlier Node issued when it opens at their index",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_replayed");
        const output = yield* makeLiveTerminalOutput(smallPolicy);
        yield* output.open(terminal.id, 1, 3n);
        yield* append(output, terminal.id, "four\n");
        yield* append(output, terminal.id, "five\n");

        expect(yield* page(output, terminal, { after: "3" })).toEqual({
          gap: undefined,
          head: "5",
          items: [
            { cursor: "4", text: "four\n" },
            { cursor: "5", text: "five\n" },
          ],
          next: undefined,
        });
        expect(yield* page(output, terminal, { after: "4" })).toEqual({
          gap: undefined,
          head: "5",
          items: [{ cursor: "5", text: "five\n" }],
          next: undefined,
        });
        expect(yield* page(output, terminal, { after: "2" })).toEqual({
          gap: "4",
          head: "5",
          items: [
            { cursor: "4", text: "four\n" },
            { cursor: "5", text: "five\n" },
          ],
          next: undefined,
        });
        database.close();
      }),
  );

  it.effect(
    "fails closed when the cursors of earlier Nodes leave none in the generation",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_output_past_range");
        const edge = liveTerminal(database, "terminal_output_last_cursor");
        const output = yield* makeLiveTerminalOutput(smallPolicy);

        expect(
          yield* Effect.flip(output.open(terminal.id, 1, 150n)),
        ).toMatchObject({ code: "saturated" });
        expect(
          yield* Effect.flip(output.open(terminal.id, 1, 100n)),
        ).toMatchObject({ code: "saturated" });
        expect(yield* page(output, terminal, { after: "0" })).toEqual({
          gap: "100",
          head: "100",
          items: [],
          next: undefined,
        });

        yield* output.open(edge.id, 1, 99n);
        expect(
          yield* Effect.flip(append(output, edge.id, "no cursor left")),
        ).toMatchObject({ code: "saturated" });
        database.close();
      }),
  );

  it.effect("serves an unavailable terminal an empty page at head 0", () =>
    Effect.gen(function* () {
      const database = makeSessionTestDatabase();
      const parameters = {
        commandId: "command_output_unavailable",
        expectedRevision: "0",
        workspaceId: "workspace_01",
      } as const;
      const created = createTerminal(
        database,
        {
          actorId: "actor_local_user",
          parameters,
          platform: "linux",
          requestDigest: terminalCreateRequestDigest(parameters),
        },
        "2026-08-12T01:00:00.000Z",
      );
      const output = yield* makeLiveTerminalOutput();

      expect(yield* page(output, created.terminal, { after: "0" })).toEqual({
        gap: undefined,
        head: "0",
        items: [],
        next: undefined,
      });
      expect(
        yield* Effect.flip(readAfter(output, created.terminal, { after: "1" })),
      ).toMatchObject({ code: "storage_conflict" });
      database.close();
    }),
  );

  it("bounds output with the scrollback limits stored output had", () => {
    expect(liveTerminalOutputPolicy).toEqual({
      generationCursors: 140_737_488_355_328n,
      globalBytes: 128 * 1024 * 1024,
      globalChunks: 131_072,
      terminalBytes: 8 * 1024 * 1024,
      terminalChunks: 50_000,
      terminalLines: 50_000,
    });
  });

  it.effect(
    "tracks 256-slot OSC block FIFO with chunk cursors, keeps raw reads intact, prunes evicted blocks, and resets on exit/generation/adoption",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_osc_blocks");
        const output = yield* makeLiveTerminalOutput();
        yield* output.open(terminal.id, 1, 0n);

        // Emit 257 blocks: FIFO retains the latest 256 while raw terminal.read keeps every chunk.
        yield* Effect.forEach(
          Array.from({ length: 257 }, (_, index) => index),
          (index) =>
            Effect.gen(function* () {
              yield* TestClock.adjust("1 second");
              yield* append(
                output,
                terminal.id,
                `\u001B]7;file:///tmp/dir_${String(index)}\u0007\u001B]133;A\u0007\u001B]133;B\u0007\u001B]133;C\u0007out-${String(index)}\u001B]133;D;${String(index % 256)}\u0007`,
              );
            }),
          { discard: true },
        );

        const events = output.liveMetadata.liveEvents(terminal.id, 1);
        expect(events?.events).toHaveLength(256);
        expect(events?.events[0]).toMatchObject({
          cwd: "/tmp/dir_1",
          endCursor: "2",
          exitCode: 1,
          startCursor: "2",
          startedAt: "1970-01-01T00:00:02.000Z",
        });
        expect(events?.events.at(-1)).toMatchObject({
          cwd: "/tmp/dir_256",
          endCursor: "257",
          exitCode: 0,
          startCursor: "257",
        });
        expect(output.liveMetadata.liveSummary(terminal.id, 1)).toEqual({
          block: events?.events.at(-1),
          generation: 1,
          terminalId: terminal.id,
        });
        // Wrong generation omits live metadata.
        expect(output.liveMetadata.liveEvents(terminal.id, 2)).toBeUndefined();
        expect(output.liveMetadata.liveSummary(terminal.id, 2)).toBeUndefined();
        // Raw read chunk 1 (block 0's output) is still untouched in the ring.
        const firstChunk = yield* page(output, terminal, {
          after: "0",
          limit: 1,
        });
        expect(firstChunk.items[0]?.text).toContain("out-0");

        // Exit drops open blocks while keeping completed blocks as long as the ring holds their chunks.
        yield* append(
          output,
          terminal.id,
          "\u001B]133;A\u0007\u001B]133;B\u0007\u001B]133;C\u0007still-running",
        );
        expect(
          output.liveMetadata.liveSummary(terminal.id, 1)?.block?.endedAt,
        ).toBeUndefined();
        yield* output.notifyExit(terminal.id);
        expect(
          output.liveMetadata.liveSummary(terminal.id, 1)?.block?.cwd,
        ).toBe("/tmp/dir_256");

        // Adoption resets parser/cwd/incomplete state.
        yield* append(
          output,
          terminal.id,
          "\u001B]7;file:///tmp/adopted\u0007\u001B]133;A\u0007\u001B]133;B\u0007\u001B]133;C\u0007",
        );
        yield* output.markScreenTruncated(terminal.id, 1);
        yield* append(output, terminal.id, "\u001B]133;D;9\u0007");
        expect(
          output.liveMetadata.liveSummary(terminal.id, 1)?.block?.exitCode,
        ).toBe(0);

        // Fresh generation clears all prior generation blocks.
        yield* output.open(terminal.id, 2, 0n);
        expect(output.liveMetadata.liveEvents(terminal.id, 2)).toBeUndefined();
        database.close();
      }),
  );

  it.effect(
    "prunes blocks as soon as their start cursor is evicted from the output ring",
    () =>
      Effect.gen(function* () {
        const database = makeSessionTestDatabase();
        const terminal = liveTerminal(database, "terminal_osc_prune");
        const output = yield* makeLiveTerminalOutput({
          ...smallPolicy,
          terminalBytes: 120,
        });
        yield* output.open(terminal.id, 1, 0n);
        yield* append(
          output,
          terminal.id,
          "\u001B]133;A\u0007\u001B]133;B\u0007\u001B]133;C\u0007\u001B]133;D;0\u0007",
        );
        expect(
          output.liveMetadata.liveEvents(terminal.id, 1)?.events,
        ).toHaveLength(1);
        // Append enough bytes to evict chunk 1.
        yield* append(output, terminal.id, "x".repeat(110));
        expect(output.liveMetadata.liveEvents(terminal.id, 1)).toBeUndefined();
        database.close();
      }),
  );
});
