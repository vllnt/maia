import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";
import {
  createTerminal,
  terminalCreateRequestDigest,
} from "../storage/index.js";

import { liveTerminalOutputPolicy, makeLiveTerminalOutput } from "./output.js";
import {
  append,
  liveTerminal,
  page,
  readAfter,
} from "./testing/output-fixture.js";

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
});
