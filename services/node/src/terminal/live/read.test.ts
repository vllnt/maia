import { Buffer } from "node:buffer";

import { it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { describe, expect } from "vitest";

import { makeSessionTestDatabase } from "../../testing/database.js";
import { seedRunningLiveTerminal } from "../../testing/live-terminal.js";
import {
  recoverLiveTerminalAuthorityAfterNodeRestart,
  showTerminal,
} from "../storage/index.js";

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
});
