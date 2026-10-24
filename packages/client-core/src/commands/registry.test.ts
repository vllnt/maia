import assert from "node:assert/strict";
import test from "node:test";

import { Effect, Fiber, Option, Stream } from "effect";

import {
  chordFromKey,
  commandDefinition,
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
  TERMINAL_COMMANDS,
  terminalKeymap,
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
        rebind(defaultKeymap(), "nav.back", ["x"]),
      );
      assert.deepEqual(global.conflicts[0]?.commands, [
        "nav.back",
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

void test("ctrl joins the chord grammar after mod and Desktop chords never carry it", () => {
  assert.deepEqual(parseChord("Shift+Ctrl+K"), {
    alt: false,
    ctrl: true,
    key: "k",
    mod: false,
    shift: true,
  });
  assert.equal(
    formatChord(parseChord("shift+alt+ctrl+mod+x") ?? press("z")),
    "mod+ctrl+alt+shift+x",
  );
  assert.equal(formatChord(parseChord("ctrl+k") ?? press("z")), "ctrl+k");
  assert.deepEqual(parseChord("mod+k"), press("k", { mod: true }));
});

void test("the terminal keymap binds its own commands and leaves Desktop's alone", () => {
  const terminal = terminalKeymap();
  const ids = [...COMMANDS, ...TERMINAL_COMMANDS].map((command) => command.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(detectConflicts(terminal), []);
  assert.deepEqual(terminal.get("launcher.open"), [":", "ctrl+k", "mod+k"]);
  assert.deepEqual(terminal.get("tree.fold"), ["h", "arrowleft"]);
  assert.equal(terminal.has("session.stop"), false);
  assert.equal(commandDefinition("app.quit").title, "Quit");
  const compiled = compileKeymap(terminal);
  assert.equal(
    resolveIn(compiled, parseChord("ctrl+k") ?? press("z"), "editor"),
    "launcher.open",
  );
  assert.equal(resolveIn(compiled, press(":"), "overlay"), "launcher.open");
  assert.equal(resolveIn(compiled, press("q"), "list"), "app.quit");
  assert.equal(resolveIn(compiled, press("o"), "list"), undefined);
  // Desktop's keymap holds no terminal command and keeps its own chords.
  const desktop = defaultKeymap();
  assert.deepEqual(
    TERMINAL_COMMANDS.filter((command) => desktop.has(command.id)),
    [],
  );
  assert.deepEqual(desktop.get("launcher.open"), ["mod+k"]);
  assert.equal(
    resolveIn(compileKeymap(desktop), press("q"), "list"),
    undefined,
  );
  assert.deepEqual(detectConflicts(desktop, new Set()), []);
});

void test("a reserved chord is refused at start and on rebinding", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const start = yield* Effect.flip(
        makeKeymapStore(terminalKeymap(), new Set(["Ctrl+K"])),
      );
      assert.deepEqual(start.conflicts, [
        { chord: "ctrl+k", commands: ["launcher.open"] },
      ]);
      const store = yield* makeKeymapStore(
        terminalKeymap(),
        new Set(["ctrl+s"]),
      );
      const refused = yield* Effect.flip(
        store.rebind("app.quit", ["q", "ctrl+s"]),
      );
      assert.deepEqual(refused.conflicts, [
        { chord: "ctrl+s", commands: ["app.quit"] },
      ]);
      assert.equal(refused.message, "Reserved shortcut ctrl+s.");
      assert.deepEqual((yield* store.current).chords.get("app.quit"), ["q"]);
      // Without the reservation, `rebind` takes the same binding.
      const free = yield* rebind(terminalKeymap(), "app.quit", ["q", "ctrl+s"]);
      assert.deepEqual(free.get("app.quit"), ["q", "ctrl+s"]);
    }),
  ));

void test("reset restores the store's own keymap and never a reserved chord", () =>
  Effect.runPromise(
    Effect.gen(function* () {
      // Desktop binds `x`; the terminal keymap does not.
      const reserved = new Set(["x"]);
      const store = yield* makeKeymapStore(terminalKeymap(), reserved);
      yield* store.rebind("app.quit", ["q", "ctrl+q"]);
      const reset = yield* store.reset;
      assert.deepEqual([...reset.chords], [...terminalKeymap()]);
      assert.deepEqual(
        [...(yield* store.current).chords],
        [...terminalKeymap()],
      );
    }),
  ));
