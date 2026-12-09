import { Effect } from "effect";
import { constVoid } from "effect/Function";
import { KeyValueStore } from "effect/persistence";
import { describe, expect, it } from "vitest";

import type { EditorOpenAsk, EditorPort, WriteOutcome } from "../frame";

import { LAST_EDITOR_KEY, openRemembering, withLastEditor } from "./open";

const inMemory = <TValue>(
  program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
) => Effect.runSync(Effect.provide(program, KeyValueStore.layerMemory));

describe("the editor this browser picked last", () => {
  it("leaves the Node's default while this browser kept none", () => {
    expect(inMemory(withLastEditor({ sessionId: "session_01" }))).toEqual({
      sessionId: "session_01",
    });
  });

  it("keeps an editor picked by name and opens the next ask with it", () => {
    expect(
      inMemory(
        Effect.gen(function* () {
          const picked = yield* withLastEditor({
            editorId: "com.example.editor",
            sessionId: "session_01",
          });
          const next = yield* withLastEditor({
            line: 3,
            path: "src/a.ts",
            sessionId: "session_02",
          });
          return { next, picked };
        }),
      ),
    ).toEqual({
      next: {
        editorId: "com.example.editor",
        line: 3,
        path: "src/a.ts",
        sessionId: "session_02",
      },
      picked: { editorId: "com.example.editor", sessionId: "session_01" },
    });
    expect(LAST_EDITOR_KEY).toBe("maia.editor.last");
  });
});

/** A port whose Node knows `known` alone, the asks it saw, and a store kept across runs. */
const nodeKnowing = (known: readonly string[]) => {
  const asks: EditorOpenAsk[] = [];
  const port: EditorPort = {
    list: constVoid,
    open: (ask, onOutcome) => {
      asks.push(ask);
      onOutcome(
        ask.editorId === undefined || known.includes(ask.editorId)
          ? { status: "done" }
          : { status: "failed", text: `No editor ${ask.editorId}.` },
      );
    },
  };
  const store = Effect.runSync(
    Effect.provide(
      Effect.service(KeyValueStore.KeyValueStore),
      KeyValueStore.layerMemory,
    ),
  );
  const run = <TValue>(
    program: Effect.Effect<TValue, never, KeyValueStore.KeyValueStore>,
  ) =>
    Effect.runSync(
      Effect.provideService(program, KeyValueStore.KeyValueStore, store),
    );
  return { asks, port, run };
};

describe("an open with the editor picked last", () => {
  it("opens once more in the Node's default when that editor is gone, then forgets it", () => {
    const { asks, port, run } = nodeKnowing([]);
    run(
      Effect.ignore(
        withLastEditor({ editorId: "configured", sessionId: "session_01" }),
      ),
    );
    const outcomes: WriteOutcome[] = [];
    const settle = (outcome: WriteOutcome) => {
      outcomes.push(outcome);
    };
    const open = openRemembering(port, run);
    open({ sessionId: "session_01" }, settle);
    open({ sessionId: "session_01" }, settle);
    expect(asks).toEqual([
      { editorId: "configured", sessionId: "session_01" },
      { sessionId: "session_01" },
      { sessionId: "session_01" },
    ]);
    expect(outcomes).toEqual([{ status: "done" }, { status: "done" }]);
  });

  it("keeps the Node's words for an editor picked by name", () => {
    const { asks, port, run } = nodeKnowing([]);
    const outcomes: WriteOutcome[] = [];
    openRemembering(port, run)(
      { editorId: "configured", sessionId: "session_01" },
      (outcome) => {
        outcomes.push(outcome);
      },
    );
    expect(asks).toHaveLength(1);
    expect(outcomes).toEqual([
      { status: "failed", text: "No editor configured." },
    ]);
  });
});
