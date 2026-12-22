import { it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";

import { makeLiveTerminalOutput } from "./output.js";
import {
  append,
  liveTerminal,
  page,
  smallPolicy,
} from "./testing/output-fixture.js";

describe("live Terminal output buffer", () => {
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
