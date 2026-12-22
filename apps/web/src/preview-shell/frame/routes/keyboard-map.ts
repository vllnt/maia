/**
 * The frame's global shortcuts (ADE-UX.md section 3): one pure function
 * from a key press to an action. The keys come from one command table (the
 * top bar's `COMMANDS`, which the frame host passes in), so the menus, the
 * shortcut sheet and the key map cannot drift. It leaves the browser its own
 * chords (Mod+T, Mod+W, Mod+L); single keys act outside text fields alone,
 * `G` starts a two-key jump, and `Mod` means Cmd on macOS and Ctrl elsewhere.
 */

/** Every action the frame runs: a command table's other ids stay the menus' own. */
const ACTIONS = [
  "go-agents",
  "go-composer",
  "go-goals",
  "go-inbox",
  "go-needs-you",
  "go-next-region",
  "go-previous-region",
  "go-personal",
  "go-projects",
  "go-routines",
  "go-sessions",
  "focus-terminal",
  "launcher",
  "new-session",
  "new-session-pick",
  "open-in-editor",
  "settings",
  "shortcuts",
  "toggle-bottom",
  "toggle-maximize",
  "toggle-panel",
  "toggle-rail",
  "toggle-session",
  "tool-browser",
  "tool-diff",
  "tool-files",
  "tool-linked-pull-requests",
  "tool-pull-request",
  "tool-terminal",
] as const;

export type ShortcutAction = (typeof ACTIONS)[number];
export const SHORTCUT_ACTIONS: ReadonlySet<string> = new Set(ACTIONS);

export const isShortcutAction = (id: string): id is ShortcutAction =>
  SHORTCUT_ACTIONS.has(id);

export type KeyPress = {
  readonly altKey: boolean;
  /** The event's time stamp in ms, for the `G` sequence's window. */
  readonly at: number;
  readonly ctrlKey: boolean;
  /** Focus is in an input, a textarea or an editable element. */
  readonly inTextField: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  /** The person holds Shift: a `Shift X` binding wins over the plain key. */
  readonly shiftKey?: boolean;
};

/** The time of the last `G`, while a jump waits for its letter. */
export type KeyState = { readonly goAt?: number };

/** How long a `G` waits for its letter. */
export const GO_WINDOW_MS = 1500;

/** The frame's keys by kind, each a lower-case key to its action. */
export type KeyBindings = {
  /** The letter after `G`. */
  readonly go: ReadonlyMap<string, ShortcutAction>;
  /** The key held with Mod; `shift+s` for `Mod Shift S`, with no fallback for shifted keys. */
  readonly mod: ReadonlyMap<string, ShortcutAction>;
  /** One key outside a text field. */
  readonly plain: ReadonlyMap<string, ShortcutAction>;
  /** One key with Shift outside a text field (`Shift N`); other shifted keys fall to `plain`. */
  readonly shift: ReadonlyMap<string, ShortcutAction>;
};

/** A command table's row as the key map reads it. */
export type CommandKeys = readonly [
  string,
  { readonly keys: readonly string[] },
];

/**
 * The chords the frame also answers beyond the table: Mod+N where the
 * browser hands it over (Chrome and Firefox keep it for a new window; the
 * Desktop app does not), and Mod+/ for the shortcut sheet.
 */
const MOD_ALIASES: readonly (readonly [string, ShortcutAction])[] = [
  ["/", "shortcuts"],
  [",", "settings"],
  ["`", "focus-terminal"],
  ["n", "new-session"],
];

/** `]` still toggles the right panel, as before the table named `Mod \` for it. */
const PLAIN_ALIASES: readonly (readonly [string, ShortcutAction])[] = [
  ["]", "toggle-panel"],
];

const KEY_ALIASES: ReadonlyMap<string, string> = new Map([
  ["ArrowDown", "Down"],
  ["ArrowLeft", "Left"],
  ["ArrowRight", "Right"],
  ["ArrowUp", "Up"],
]);

const lower = (key: string) =>
  key.length === 1 ? key.toLowerCase() : (KEY_ALIASES.get(key) ?? key);

/**
 * The frame's bindings from a command table: `G X` jumps, `Mod X` and
 * `Mod Shift X` chords and single keys. Native menu labels can advertise
 * a different chord from the one the browser receives.
 */
export const keyBindingsOf = (commands: Iterable<CommandKeys>): KeyBindings => {
  const rows = [...commands].flatMap(([id, { keys }]) => {
    if (!isShortcutAction(id)) return [];
    const [first = "", second, third] = keys;
    if (keys.length === 1) return [{ id, key: lower(first), map: "plain" }];
    if (first === "Mod" && second === "Shift" && third !== undefined)
      return [{ id, key: `shift+${lower(third)}`, map: "mod" }];
    if (keys.length !== 2 || second === undefined) return [];
    if (first === "G") return [{ id, key: lower(second), map: "go" }];
    if (first === "Shift") return [{ id, key: lower(second), map: "shift" }];
    return first === "Mod" ? [{ id, key: lower(second), map: "mod" }] : [];
  });
  const mapOf = (map: string) =>
    rows
      .filter((row) => row.map === map)
      .map(({ id, key }): readonly [string, ShortcutAction] => [key, id]);
  const go = new Map(mapOf("go"));
  const module_ = new Map([...MOD_ALIASES, ...mapOf("mod")]);
  const plain = new Map([...PLAIN_ALIASES, ...mapOf("plain")]);
  const shift = new Map(mapOf("shift"));
  return { go, mod: module_, plain, shift };
};

export type KeyResult = {
  /** Absent when the press is not a shortcut: let it through. */
  readonly action?: ShortcutAction;
  /**
   * The press belongs to a `G` jump: the frame takes it before the page
   * sees it, so `G S` never also snoozes in the Inbox.
   */
  readonly exclusive?: true;
  /** The press belongs to a shortcut: the frame stops the page's default. */
  readonly handled: boolean;
  readonly state: KeyState;
};

const IDLE: KeyState = {};

const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  "Alt",
  "AltGraph",
  "Control",
  "Meta",
  "Shift",
]);

/** The letter after a `G` within its window: a jump, or a key swallowed so the page's own single keys never fire. */
const afterGo = (key: string, bindings: KeyBindings): KeyResult => {
  const action = bindings.go.get(key);
  return action === undefined
    ? { exclusive: true, handled: true, state: IDLE }
    : { action, exclusive: true, handled: true, state: IDLE };
};

const outcomeOf = (action: ShortcutAction | undefined): KeyResult =>
  action === undefined
    ? { handled: false, state: IDLE }
    : { action, handled: true, state: IDLE };

const isPlainBlocked = (press: KeyPress, key: string) =>
  press.inTextField ||
  press.metaKey ||
  press.ctrlKey ||
  press.altKey ||
  key === "Tab" ||
  key === "Escape";

/** Resolves one key press against the pending `G`, if any. */
export const resolveKey = (
  state: KeyState,
  press: KeyPress,
  bindings: KeyBindings,
): KeyResult => {
  if (MODIFIER_KEYS.has(press.key)) return { handled: false, state };
  const key = lower(press.key);
  const module_ = press.metaKey || press.ctrlKey;
  if (module_ && !press.altKey)
    return outcomeOf(
      bindings.mod.get(press.shiftKey === true ? `shift+${key}` : key),
    );
  if (press.key === "F6" && !module_ && !press.altKey)
    return outcomeOf(
      press.shiftKey === true ? "go-previous-region" : "go-next-region",
    );
  if (isPlainBlocked(press, key)) return { handled: false, state: IDLE };
  if (state.goAt !== undefined && press.at - state.goAt <= GO_WINDOW_MS)
    return afterGo(key, bindings);
  if (key === "g" && bindings.go.size > 0)
    return { exclusive: true, handled: true, state: { goAt: press.at } };
  return outcomeOf(
    (press.shiftKey === true ? bindings.shift.get(key) : undefined) ??
      bindings.plain.get(key),
  );
};

/** Prints `Mod` for the person's platform. */
export const keyLabelOf = (key: string, isMac: boolean) => {
  if (key !== "Mod") return key;
  return isMac ? "⌘" : "Ctrl";
};

type FieldChord = {
  readonly field:
    "checkout" | "effort" | "executor" | "machine" | "model" | "permission";
  readonly letter: string;
  readonly opens?: true;
  readonly shiftOnly?: true;
};

/** The effort chord uses Shift because Alt+E can open the browser menu. */
export const FIELD_CHORDS: readonly FieldChord[] = [
  { field: "effort", letter: "E", opens: true, shiftOnly: true },
  { field: "model", letter: "M", opens: true },
  { field: "machine", letter: "H" },
  { field: "permission", letter: "P" },
  { field: "checkout", letter: "W" },
  { field: "executor", letter: "X" },
];

/** The picker's chords, from its own key map. */
export const PICKER_SHORTCUTS = {
  id: "picker",
  note: "Tab to the picker chip and press Enter to open it. Alt chords work in the message box where the browser delivers them. On Apple keyboards, use the chip so Option stays available for typing. Shift reverses a field step.",
  shortcuts: [
    ...FIELD_CHORDS.map(({ field, letter, opens, shiftOnly }) => ({
      action:
        opens === true
          ? `Open the picker at the ${field === "checkout" ? "worktree" : field}`
          : `Step the ${field === "checkout" ? "worktree" : field}`,
      keys: [
        ...(shiftOnly === true ? [] : [`Alt+${letter}`]),
        `Alt+Shift+${letter}`,
      ],
    })),
    { action: "Browse harness tabs or efforts", keys: ["Left", "Right"] },
    { action: "Browse the models", keys: ["Up", "Down"] },
    {
      action: "Pick a numbered model from the focused model list",
      keys: ["1…9"],
    },
    {
      action: "Toggle the active model's favorite from the model list",
      keys: ["F"],
    },
    { action: "Clear model search, then close the picker", keys: ["Esc"] },
  ],
  title: "Session picker",
};
