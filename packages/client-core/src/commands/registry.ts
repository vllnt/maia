import { Data, Effect, Option, type Stream, SubscriptionRef } from "effect";

/**
 * Where a key press lands. `global` commands fire everywhere; each other kind
 * fires when that surface owns the keyboard: `list` when no text field or
 * overlay has focus, `editor` inside a text field, `overlay` while a launcher,
 * sheet or help overlay is open.
 */
export type CommandContext = "editor" | "global" | "list" | "overlay";

/** Stable command IDs; persisted keymaps and tests address commands by them. */
export type CommandId =
  | "attention.next"
  | "attention.open"
  | "attention.previous"
  | "composer.cancelDictation"
  | "composer.dictate"
  | "composer.send"
  | "detail.close"
  | "help.toggle"
  | "launcher.open"
  | "list.filter"
  | "nav.back"
  | "nav.forward"
  | "overlay.close"
  | "page.next"
  | "page.previous"
  | "session.archive"
  | "session.bulkCreate"
  | "session.new"
  | "session.stop"
  | "turn.interrupt"
  | "turn.wait"
  | "view.attention"
  | "view.home"
  | "view.nodes"
  | "view.onboarding"
  | "view.portfolio";

export type CommandSection = "Compose" | "Create" | "Navigate" | "Session";

export type CommandDefinition = {
  readonly context: CommandContext;
  readonly defaultChords: readonly string[];
  readonly id: CommandId;
  /** The Node operation the command needs; absent for pure navigation. */
  readonly operation?: string;
  readonly section: CommandSection;
  readonly title: string;
  /** Why the command cannot run on today's Node, when it cannot. */
  readonly unavailable?: string;
};

/** A normalized key press. `mod` is Command on macOS and Control elsewhere. */
export type KeyChord = {
  readonly alt: boolean;
  readonly key: string;
  readonly mod: boolean;
  readonly shift: boolean;
};

export type Keymap = ReadonlyMap<CommandId, readonly string[]>;

export type KeymapConflict = {
  readonly chord: string;
  readonly commands: readonly CommandId[];
};

export class KeymapError extends Data.TaggedError("KeymapError")<{
  readonly conflicts: readonly KeymapConflict[];
  readonly invalid: readonly string[];
  readonly message: string;
}> {}

export const COMMANDS: readonly CommandDefinition[] = [
  {
    context: "global",
    defaultChords: ["mod+k"],
    id: "launcher.open",
    section: "Navigate",
    title: "Search",
  },
  {
    context: "list",
    defaultChords: ["?"],
    id: "help.toggle",
    section: "Navigate",
    title: "Keyboard shortcuts",
  },
  {
    context: "overlay",
    defaultChords: ["escape"],
    id: "overlay.close",
    section: "Navigate",
    title: "Close",
  },
  {
    context: "list",
    defaultChords: ["escape"],
    id: "detail.close",
    section: "Navigate",
    title: "Back to the list",
  },
  {
    context: "list",
    defaultChords: ["j", "arrowdown"],
    id: "attention.next",
    section: "Navigate",
    title: "Next item",
  },
  {
    context: "list",
    defaultChords: ["k", "arrowup"],
    id: "attention.previous",
    section: "Navigate",
    title: "Previous item",
  },
  {
    context: "list",
    defaultChords: ["enter", "o"],
    id: "attention.open",
    section: "Navigate",
    title: "Open",
  },
  {
    context: "list",
    defaultChords: ["1"],
    id: "view.home",
    section: "Navigate",
    title: "Go to Home",
  },
  {
    context: "list",
    defaultChords: ["2"],
    id: "view.attention",
    section: "Navigate",
    title: "Go to Needs attention",
  },
  {
    context: "list",
    defaultChords: ["3"],
    id: "view.portfolio",
    section: "Navigate",
    title: "Go to Sessions",
  },
  {
    context: "list",
    defaultChords: ["4"],
    id: "view.nodes",
    section: "Navigate",
    title: "Go to Nodes",
  },
  {
    context: "list",
    defaultChords: [],
    id: "view.onboarding",
    section: "Navigate",
    title: "Get started",
  },
  {
    context: "list",
    defaultChords: ["/"],
    id: "list.filter",
    section: "Navigate",
    title: "Search Sessions",
  },
  {
    context: "global",
    defaultChords: ["mod+["],
    id: "nav.back",
    section: "Navigate",
    title: "Back",
  },
  {
    context: "global",
    defaultChords: ["mod+]"],
    id: "nav.forward",
    section: "Navigate",
    title: "Forward",
  },
  {
    context: "list",
    defaultChords: ["]"],
    id: "page.next",
    section: "Navigate",
    title: "Next page",
  },
  {
    context: "list",
    defaultChords: ["["],
    id: "page.previous",
    section: "Navigate",
    title: "Previous page",
  },
  {
    context: "list",
    defaultChords: ["x"],
    id: "session.stop",
    operation: "session.stop",
    section: "Session",
    title: "Stop Session",
  },
  {
    context: "list",
    defaultChords: ["a"],
    id: "session.archive",
    operation: "session.archive",
    section: "Session",
    title: "Archive Session",
  },
  {
    context: "list",
    defaultChords: ["w"],
    id: "turn.wait",
    operation: "turn.wait",
    section: "Session",
    title: "Wait for reply",
  },
  {
    context: "global",
    defaultChords: ["mod+."],
    id: "turn.interrupt",
    operation: "turn.interrupt",
    section: "Session",
    title: "Interrupt reply",
  },
  {
    context: "list",
    defaultChords: ["n"],
    id: "session.new",
    operation: "session.create",
    section: "Create",
    title: "New Session",
  },
  {
    context: "list",
    defaultChords: ["b"],
    id: "session.bulkCreate",
    operation: "session.create",
    section: "Create",
    title: "New Sessions from a list",
  },
  {
    context: "editor",
    defaultChords: ["mod+shift+d"],
    id: "composer.dictate",
    section: "Compose",
    title: "Start or stop on-device dictation",
  },
  {
    context: "editor",
    defaultChords: ["escape"],
    id: "composer.cancelDictation",
    section: "Compose",
    title: "Cancel dictation and keep the draft",
  },
  {
    context: "editor",
    defaultChords: ["mod+enter"],
    id: "composer.send",
    operation: "turn.send",
    section: "Compose",
    title: "Send",
  },
];

const MODIFIERS = new Set(["alt", "mod", "shift"]);
const NAMED_KEYS = new Set([
  "arrowdown",
  "arrowleft",
  "arrowright",
  "arrowup",
  "backspace",
  "delete",
  "end",
  "enter",
  "escape",
  "home",
  "pagedown",
  "pageup",
  "space",
  "tab",
]);

const isLetter = (key: string): boolean => /^[a-z]$/u.test(key);

/**
 * Parses `mod+shift+k`. Shift counts on letters and named keys alone,
 * because a printable symbol such as `?` already carries it.
 */
export const parseChord = (text: string): KeyChord | undefined => {
  const parts = text.toLowerCase().split("+");
  const last = parts.at(-1);
  const key = last === "" && text.endsWith("+") ? "+" : last;
  const modifiers = (
    last === "" ? parts.slice(0, -2) : parts.slice(0, -1)
  ).filter((part) => part !== "");
  if (key === undefined || key === "") return undefined;
  if (modifiers.some((modifier) => !MODIFIERS.has(modifier))) return undefined;
  if (key.length > 1 && !NAMED_KEYS.has(key)) return undefined;
  const shift = modifiers.includes("shift");
  return {
    alt: modifiers.includes("alt"),
    key,
    mod: modifiers.includes("mod"),
    shift: shift && (isLetter(key) || NAMED_KEYS.has(key)),
  };
};

/** The canonical text of a chord: `mod+alt+shift+key`. */
export const formatChord = (chord: KeyChord): string =>
  [
    ...(chord.mod ? ["mod"] : []),
    ...(chord.alt ? ["alt"] : []),
    ...(chord.shift ? ["shift"] : []),
    chord.key,
  ].join("+");

/** Normalizes a platform key event; ` ` becomes `space`. */
export const chordFromKey = (event: {
  readonly alt: boolean;
  readonly key: string;
  readonly mod: boolean;
  readonly shift: boolean;
}): KeyChord => {
  const lower = event.key === " " ? "space" : event.key.toLowerCase();
  return {
    alt: event.alt,
    key: lower,
    mod: event.mod,
    shift: event.shift && (isLetter(lower) || NAMED_KEYS.has(lower)),
  };
};

export const defaultKeymap = (): Keymap =>
  new Map(COMMANDS.map((command) => [command.id, command.defaultChords]));

const chordsOf = (keymap: Keymap, id: CommandId): readonly string[] =>
  keymap.get(id) ?? [];

const overlaps = (left: CommandContext, right: CommandContext): boolean =>
  left === right || left === "global" || right === "global";

const commandById = new Map(COMMANDS.map((command) => [command.id, command]));

export const commandDefinition = (id: CommandId): CommandDefinition => {
  const command = commandById.get(id);
  if (command === undefined) throw new RangeError(`Unknown command ${id}.`);
  return command;
};

/** Every parsed binding as `[chord, command]`, in registry order. */
const bindings = (keymap: Keymap): readonly (readonly [string, CommandId])[] =>
  COMMANDS.flatMap((command) =>
    chordsOf(keymap, command.id).flatMap((text) => {
      const chord = parseChord(text);
      return chord === undefined
        ? []
        : [[formatChord(chord), command.id] as const];
    }),
  );

/** Pairs of commands that one chord would trigger in the same surface. */
export const detectConflicts = (keymap: Keymap): readonly KeymapConflict[] => {
  const byChord = bindings(keymap).reduce<ReadonlyMap<string, CommandId[]>>(
    (groups, [chord, id]) =>
      new Map(groups).set(chord, [...(groups.get(chord) ?? []), id]),
    new Map(),
  );
  return [...byChord].flatMap(([chord, ids]) => {
    const clashing = ids.filter((id, index) =>
      ids.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          overlaps(
            commandDefinition(id).context,
            commandDefinition(other).context,
          ),
      ),
    );
    return clashing.length > 0 ? [{ chord, commands: clashing }] : [];
  });
};

const invalidChords = (keymap: Keymap): readonly string[] =>
  COMMANDS.flatMap((command) =>
    chordsOf(keymap, command.id).filter(
      (text) => parseChord(text) === undefined,
    ),
  );

/** Returns the new keymap, or why the Node client refuses the binding. */
export const rebind = (
  keymap: Keymap,
  id: CommandId,
  chords: readonly string[],
): Effect.Effect<Keymap, KeymapError> => {
  const next = new Map(keymap).set(id, [...chords]);
  const invalid = invalidChords(next);
  const conflicts = detectConflicts(next);
  return invalid.length === 0 && conflicts.length === 0
    ? Effect.succeed(next)
    : Effect.fail(
        new KeymapError({
          conflicts,
          invalid,
          message:
            invalid.length > 0
              ? `Unrecognized shortcut ${invalid.join(", ")}.`
              : `Shortcut already used by ${conflicts
                  .flatMap((conflict) => conflict.commands)
                  .filter((other) => other !== id)
                  .join(", ")}.`,
        }),
      );
};

/** A lookup from chord and surface to the one command it runs. */
export type CompiledKeymap = {
  readonly chords: Keymap;
  readonly resolve: (
    chord: KeyChord,
    context: Exclude<CommandContext, "global">,
  ) => Option.Option<CommandId>;
};

export const compileKeymap = (keymap: Keymap): CompiledKeymap => {
  const table = new Map(
    bindings(keymap).map(([chord, id]) => [
      `${commandDefinition(id).context} ${chord}`,
      id,
    ]),
  );
  return {
    chords: keymap,
    resolve: (chord, context) => {
      const key = formatChord(chord);
      return Option.fromNullishOr(
        table.get(`${context} ${key}`) ?? table.get(`global ${key}`),
      );
    },
  };
};

/** The current keymap; rebinding validates before it replaces the old one. */
export type KeymapStore = {
  readonly changes: Stream.Stream<CompiledKeymap>;
  readonly current: Effect.Effect<CompiledKeymap>;
  readonly rebind: (
    id: CommandId,
    chords: readonly string[],
  ) => Effect.Effect<CompiledKeymap, KeymapError>;
  readonly reset: Effect.Effect<CompiledKeymap>;
};

export const makeKeymapStore = (
  initial: Keymap = defaultKeymap(),
): Effect.Effect<KeymapStore, KeymapError> =>
  Effect.gen(function* () {
    const invalid = invalidChords(initial);
    const conflicts = detectConflicts(initial);
    if (invalid.length > 0 || conflicts.length > 0)
      return yield* new KeymapError({
        conflicts,
        invalid,
        message: "The keymap has conflicting or unrecognized shortcuts.",
      });
    const ref = yield* SubscriptionRef.make(compileKeymap(initial));
    return {
      changes: SubscriptionRef.changes(ref),
      current: SubscriptionRef.get(ref),
      rebind: (id, chords) =>
        SubscriptionRef.get(ref).pipe(
          Effect.flatMap((compiled) => rebind(compiled.chords, id, chords)),
          Effect.map(compileKeymap),
          Effect.tap((compiled) => SubscriptionRef.set(ref, compiled)),
        ),
      reset: Effect.sync(() => compileKeymap(defaultKeymap())).pipe(
        Effect.tap((compiled) => SubscriptionRef.set(ref, compiled)),
      ),
    };
  });
