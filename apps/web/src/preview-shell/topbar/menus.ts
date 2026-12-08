/**
 * The command table: every command's name and shortcut, by id. The
 * launcher, the shortcuts sheet and a shell's native menus read
 * `COMMANDS`, so a command has one name and one shortcut everywhere; the
 * app draws no menu bar of its own.
 *
 * Keys follow the frame's keyboard map: `Mod` is Cmd on macOS and Ctrl
 * elsewhere, a chord holds a modifier (`["Mod", "K"]`), and a list of plain
 * keys is a sequence (`["G", "P"]`). The frame builds its key map from this
 * table (`keyBindingsOf`): every `go-*` jump, the toggles, the launcher, New
 * Session and the shortcut sheet. The browser owns `go-back` and
 * `go-forward`; the Inbox runs the `inbox-*` keys on its page; the message
 * box answers the `composer-*` keys, a Sessions row `row-peek` and a
 * question card `answer-pick`. A command with no keys has no shortcut yet.
 * A page's key wins over the frame's where both use one (D, P): the Inbox's
 * Done and a focused Sessions row's Pin, the Diff and Pull request tools
 * everywhere else.
 */

import type { PaneKind, ToolsMenuRows } from "../dock";
import type { NativeMenuRow, NativeMenus, ShortcutAction } from "../frame";

export type Command = {
  /** Empty when the command has no shortcut. */
  readonly keys: readonly string[];
  readonly label: string;
};

/** Every command, by id; `CommandId` reads its ids from here, so none is missing. */
const ENTRIES = [
  ["about", { keys: [], label: "About Maia" }],
  ["answer-pick", { keys: ["1…9"], label: "Pick an answer by its number" }],
  [
    "composer-background",
    {
      keys: ["Mod", "Enter"],
      label: "Start in the background, or queue behind the running turn",
    },
  ],
  [
    "composer-leave",
    { keys: ["Esc"], label: "Leave the message box for the conversation" },
  ],
  ["composer-newline", { keys: ["Shift", "Enter"], label: "New line" }],
  ["focus-terminal", { keys: ["Ctrl", "`"], label: "Focus terminal" }],
  ["go-agents", { keys: ["G", "A"], label: "Agents" }],
  ["go-back", { keys: ["Mod", "["], label: "Back" }],
  ["go-composer", { keys: ["G", "C"], label: "Focus chat" }],
  ["go-forward", { keys: ["Mod", "]"], label: "Forward" }],
  ["go-goals", { keys: ["G", "G"], label: "Goals" }],
  ["go-inbox", { keys: ["G", "I"], label: "Inbox" }],
  ["go-needs-you", { keys: ["G", "N"], label: "Next that needs you" }],
  // G M ("my Workspace"): Firefox keeps Cmd+Shift+P for a private window.
  ["go-personal", { keys: ["G", "M"], label: "Personal" }],
  ["go-projects", { keys: ["G", "P"], label: "Projects" }],
  ["go-routines", { keys: ["G", "R"], label: "Routines" }],
  ["go-sessions", { keys: ["G", "S"], label: "Focus the panel" }],
  ["inbox-done", { keys: ["D"], label: "Mark the item done" }],
  ["inbox-next", { keys: ["J"], label: "Next item" }],
  ["inbox-open", { keys: ["Enter"], label: "Open the item" }],
  ["inbox-previous", { keys: ["K"], label: "Previous item" }],
  [
    "inbox-snooze",
    { keys: ["H"], label: "Snooze the item until tomorrow 9:00" },
  ],
  ["inbox-unread", { keys: ["U"], label: "Mark read or unread" }],
  ["launcher", { keys: ["Mod", "K"], label: "Open the launcher" }],
  ["new-agent", { keys: [], label: "New Agent" }],
  ["new-goal", { keys: [], label: "New goal" }],
  ["new-loose-session", { keys: [], label: "New Session (no Project)" }],
  ["new-routine", { keys: [], label: "New Routine" }],
  ["new-session", { keys: ["N"], label: "New Session" }],
  [
    "open-in-editor",
    { keys: ["Mod", "Shift", "O"], label: "Open the Session in an editor" },
  ],
  [
    "row-archive",
    { keys: ["E"], label: "Archive the focused Session (with Undo)" },
  ],
  ["row-peek", { keys: ["Space"], label: "Peek at the focused Session" }],
  ["row-pin", { keys: ["P"], label: "Pin or unpin the focused Session" }],
  ["row-rename", { keys: ["R"], label: "Rename the focused Session" }],
  ["settings", { keys: [], label: "Settings…" }],
  [
    "new-session-pick",
    { keys: ["Shift", "N"], label: "New Session in another Project" },
  ],
  ["shortcuts", { keys: ["?"], label: "Keyboard shortcuts" }],
  ["sign-out", { keys: [], label: "Sign out" }],
  ["tab-automation", { keys: [], label: "Automation tab" }],
  ["tab-home", { keys: [], label: "Home tab" }],
  ["tab-settings", { keys: [], label: "Settings tab" }],
  ["tool-browser", { keys: ["B"], label: "Browser" }],
  // Device waits for its pane: no key until it opens one.
  ["tool-device", { keys: [], label: "Device" }],
  ["tool-diff", { keys: ["D"], label: "Diff" }],
  ["tool-files", { keys: ["F"], label: "Files" }],
  ["tool-linked-pull-requests", { keys: ["L"], label: "Linked pull requests" }],
  ["tool-pull-request", { keys: ["P"], label: "Pull request" }],
  ["tool-terminal", { keys: ["T"], label: "Terminal" }],
  ["toggle-bottom", { keys: ["Mod", "J"], label: "Toggle bottom panel" }],
  ["toggle-maximize", { keys: ["Mod", "Shift", "M"], label: "Maximize panel" }],
  ["toggle-panel", { keys: ["Mod", "\\"], label: "Toggle right panel" }],
  ["toggle-rail", { keys: ["["], label: "Toggle sidebar" }],
  [
    "toggle-session",
    { keys: ["Mod", "Shift", "S"], label: "Toggle Session tab" },
  ],
] as const;

export type CommandId = (typeof ENTRIES)[number][0];

export const COMMANDS: ReadonlyMap<CommandId, Command> = new Map<
  CommandId,
  Command
>(ENTRIES);

/** A command's name and keys; an id the table lacks shows as itself, with no keys. */
export const commandOf = (id: CommandId): Command =>
  COMMANDS.get(id) ?? { keys: [], label: id };

const MODIFIERS: ReadonlySet<string> = new Set(["Alt", "Ctrl", "Mod", "Shift"]);
const MAC_NAMES: ReadonlyMap<string, string> = new Map([
  ["Alt", "⌥"],
  ["Ctrl", "⌃"],
  ["Mod", "⌘"],
  ["Shift", "⇧"],
]);
const PC_NAMES: ReadonlyMap<string, string> = new Map([
  ["Alt", "Alt"],
  ["Ctrl", "Ctrl"],
  ["Mod", "Ctrl"],
  ["Shift", "Shift"],
]);

/**
 * Prints a shortcut for the person's platform: `⌘K` on macOS, `Ctrl+K`
 * elsewhere; a sequence of plain keys prints with spaces (`G P`).
 */
export const formatShortcut = (keys: readonly string[], isMac: boolean) => {
  if (!keys.some((key) => MODIFIERS.has(key))) return keys.join(" ");
  const names = isMac ? MAC_NAMES : PC_NAMES;
  return keys.map((key) => names.get(key) ?? key).join(isMac ? "" : "+");
};

/**
 * The right dock's Tools menu, in its order: each opens or focuses its pane;
 * Device has no pane yet, so the menu shows it turned off.
 */
export const TOOL_IDS = [
  "tool-browser",
  "tool-terminal",
  "tool-files",
  "tool-diff",
  "tool-pull-request",
  "tool-linked-pull-requests",
  "tool-device",
] as const satisfies readonly CommandId[];

/** The Tools menu's layout rows, after the tools. */
export const LAYOUT_IDS = [
  "toggle-maximize",
  "toggle-bottom",
  "toggle-panel",
] as const satisfies readonly CommandId[];

export type Tool = Extract<ShortcutAction, `tool-${string}`>;

/** The pane each tool's key and row open or focus, in the dock that holds it. */
export const TOOL_PANES: Readonly<Record<Tool, PaneKind>> = {
  "tool-browser": "browser",
  "tool-diff": "changes",
  "tool-files": "files",
  "tool-linked-pull-requests": "linkedPullRequests",
  "tool-pull-request": "pullRequest",
  "tool-terminal": "terminal",
};

export const isTool = (id: string): id is Tool => Object.hasOwn(TOOL_PANES, id);

/** Which panes show now: the top bar offers the sidebar button while the sidebar stays shut. */
export type PanesShown = {
  readonly bottom: boolean;
  readonly panel: boolean;
  readonly rail: boolean;
};

/**
 * The table ids each native menu of a shell lists, besides Go, which lists
 * every `go-*` id. Labels and shortcuts come from `COMMANDS` alone; this
 * names the menus' rows, the File rows those of the page's own File menu.
 */
export const NATIVE_MENU_IDS = {
  app: ["settings"],
  file: [
    "new-session",
    "new-loose-session",
    "new-goal",
    "new-agent",
    "new-routine",
  ],
  help: ["shortcuts"],
  view: [
    "toggle-rail",
    "toggle-panel",
    "toggle-bottom",
    "toggle-maximize",
    "launcher",
    ...TOOL_IDS.filter((id) => id !== "tool-device"),
  ],
} as const satisfies Record<
  Exclude<keyof NativeMenus, "go">,
  readonly CommandId[]
>;

/** Back and Forward close the Go menu, after its pages. */
const HISTORY: ReadonlySet<CommandId> = new Set(["go-back", "go-forward"]);

/** Every `go-*` id of the table, the pages first. */
export const goIds = (): readonly CommandId[] => {
  const go = [...COMMANDS.keys()].filter((id) => id.startsWith("go-"));
  return [...go.filter((id) => !HISTORY.has(id)), ...HISTORY];
};

const nativeRowOf = (id: CommandId): NativeMenuRow => ({
  id,
  ...commandOf(id),
});

/** A shell's native menus, read from the command table. */
export const nativeMenusOf = (): NativeMenus => ({
  app: NATIVE_MENU_IDS.app.map(nativeRowOf),
  file: NATIVE_MENU_IDS.file.map(nativeRowOf),
  go: goIds().map(nativeRowOf),
  help: NATIVE_MENU_IDS.help.map(nativeRowOf),
  view: NATIVE_MENU_IDS.view.map(nativeRowOf),
});

/**
 * The right dock's Tools menu from the table, as `nativeMenusOf` builds a
 * shell's menus: picking a row runs it through the frame's command runner,
 * as its key and the launcher do. Device stays off until it has a pane.
 */
export const toolsMenuOf = (
  run: (id: CommandId) => void,
  isMac: boolean,
): ToolsMenuRows => {
  const rowOf = (id: CommandId) => ({
    ...(id === "tool-device" ? { disabled: true } : {}),
    id,
    label: commandOf(id).label,
    run: () => {
      run(id);
    },
    shortcut: formatShortcut(commandOf(id).keys, isMac),
  });
  return { layout: LAYOUT_IDS.map(rowOf), tools: TOOL_IDS.map(rowOf) };
};

const COMMAND_IDS: ReadonlySet<string> = new Set(COMMANDS.keys());

/** Whether a shell sent an id of the table. */
export const isCommandId = (id: string): id is CommandId => COMMAND_IDS.has(id);
