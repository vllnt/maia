import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Option, Stream } from "effect";

import {
  chordFromKey,
  COMMANDS,
  type CompiledKeymap,
  compileKeymap,
  defaultKeymap,
  detectConflicts,
  formatChord,
  type KeyChord,
  makeKeymapStore,
  parseChord,
  rebind,
} from "./registry.js";

const press = (
  key: string,
  modifiers: Partial<Record<"alt" | "mod" | "shift", boolean>> = {},
) =>
  chordFromKey({
    alt: modifiers.alt ?? false,
    key,
    mod: modifiers.mod ?? false,
    shift: modifiers.shift ?? false,
  });

const resolveIn = (
  keymap: CompiledKeymap,
  chord: KeyChord,
  context: "editor" | "list" | "overlay",
) => Option.getOrUndefined(keymap.resolve(chord, context));

void test("command IDs are unique and the default keymap has no conflicts", () => {
  assert.equal(
    new Set(COMMANDS.map((command) => command.id)).size,
    COMMANDS.length,
  );
  assert.deepEqual(detectConflicts(defaultKeymap()), []);
});

void test("chords normalize modifiers, named keys and shifted symbols", () => {
  assert.equal(
    formatChord(parseChord("Shift+Mod+K") ?? press("x")),
    "mod+shift+k",
  );
  assert.equal(parseChord("hyper+k"), undefined);
  assert.equal(parseChord("mod+notakey"), undefined);
  assert.equal(formatChord(press("?", { shift: true })), "?");
  assert.equal(formatChord(press("K", { shift: true })), "shift+k");
  assert.equal(formatChord(press(" ")), "space");
  assert.equal(formatChord(parseChord("mod++") ?? press("x")), "mod++");
});

void test("a chord resolves only in its surface or globally", () => {
  const keymap = compileKeymap(defaultKeymap());
  assert.equal(
    resolveIn(keymap, press("k", { mod: true }), "editor"),
    "launcher.open",
  );
  assert.equal(resolveIn(keymap, press("j"), "list"), "attention.next");
  assert.equal(resolveIn(keymap, press("j"), "editor"), undefined);
  assert.equal(resolveIn(keymap, press("escape"), "overlay"), "overlay.close");
  assert.equal(resolveIn(keymap, press("escape"), "list"), "detail.close");
  assert.equal(
    resolveIn(keymap, press("enter", { mod: true }), "editor"),
    "composer.send",
  );
  assert.equal(
    resolveIn(keymap, press("enter", { mod: true }), "list"),
    undefined,
  );
  // Dictation keys act in the composer field and nowhere else.
  assert.equal(
    resolveIn(keymap, press("D", { mod: true, shift: true }), "editor"),
    "composer.dictate",
  );
  assert.equal(
    resolveIn(keymap, press("d", { mod: true, shift: true }), "list"),
    undefined,
  );
  assert.equal(
    resolveIn(keymap, press("escape"), "editor"),
    "composer.cancelDictation",
  );
});

void test("rebinding rejects conflicts and unknown keys and keeps the old map", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const conflict = yield* Effect.flip(
        rebind(defaultKeymap(), "session.stop", ["j"]),
      );
      assert.deepEqual(conflict.conflicts, [
        { chord: "j", commands: ["attention.next", "session.stop"] },
      ]);
      // A global chord clashes with every surface.
      const global = yield* Effect.flip(
        rebind(defaultKeymap(), "work.toggleMaximized", ["x"]),
      );
      assert.deepEqual(global.conflicts[0]?.commands, [
        "work.toggleMaximized",
        "session.stop",
      ]);
      const unknown = yield* Effect.flip(
        rebind(defaultKeymap(), "session.stop", ["mod+nope"]),
      );
      assert.deepEqual(unknown.invalid, ["mod+nope"]);
      // The same chord in two disjoint surfaces is not a conflict.
      const disjoint = yield* rebind(defaultKeymap(), "composer.send", [
        "enter",
      ]);
      assert.deepEqual(disjoint.get("composer.send"), ["enter"]);
    }),
  ));

void test("the store publishes accepted rebindings and keeps rejected ones out", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* makeKeymapStore();
        const seen: string[] = [];
        const fiber = yield* Effect.forkScoped(
          Stream.runForEach(store.changes, (compiled) =>
            Effect.sync(() => {
              seen.push((compiled.chords.get("session.stop") ?? []).join(","));
            }),
          ),
        );
        yield* Effect.yieldNow;
        yield* store.rebind("session.stop", ["shift+x"]);
        yield* Effect.flip(store.rebind("session.stop", ["k"]));
        const current = yield* store.current;
        assert.equal(
          resolveIn(current, press("x", { shift: true }), "list"),
          "session.stop",
        );
        assert.equal(resolveIn(current, press("x"), "list"), undefined);
        yield* store.reset;
        yield* Effect.yieldNow;
        yield* Fiber.interrupt(fiber);
        assert.deepEqual(seen, ["x", "shift+x", "x"]);
        const invalid = yield* Effect.flip(
          makeKeymapStore(new Map(defaultKeymap()).set("session.new", ["j"])),
        );
        assert.equal(invalid.conflicts.length, 1);
      }),
    ),
  ));
