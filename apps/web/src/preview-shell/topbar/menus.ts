/**
 * The menu bar as data: the shortcut table, the Maia menu and the menus of
 * each screen. The bar renders what `menusFor` returns, and the launcher and
 * the shortcuts sheet read `COMMANDS`, so a command has one name and one
 * shortcut everywhere.
 *
 * Keys follow the frame's keyboard map: `Mod` is Cmd on macOS and Ctrl
 * elsewhere, a chord holds a modifier (`["Mod", "K"]`), and a list of plain
 * keys is a sequence (`["G", "P"]`). The frame builds its key map from this
 * table (`keyBindingsOf`): every `go-*` jump, the toggles, the launcher, New
 * Session and the shortcut sheet. The browser owns `go-back` and
 * `go-forward`; the Inbox runs the `inbox-*` keys on its page; the message
 * box answers the `composer-*` keys, a Sessions row `row-peek` and a
 * question card `answer-pick`. A command with no keys has no shortcut yet.
 */

import type { NativeMenuRow, NativeMenus } from "../frame";

import type { RecentSession } from "./model";
import { type Screen, settingsHref, workspaceHref } from "./route";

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
  ["toggle-bottom", { keys: ["Mod", "J"], label: "Toggle bottom panel" }],
  ["toggle-panel", { keys: ["]"], label: "Toggle right panel" }],
  ["toggle-rail", { keys: ["["], label: "Toggle sidebar" }],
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

export type MenuItem =
  | {
      readonly href: string;
      readonly keys: readonly string[];
      readonly kind: "link";
      readonly label: string;
    }
  | {
      readonly id: CommandId;
      readonly keys: readonly string[];
      readonly kind: "command";
      readonly label: string;
      /** Why this screen cannot run it: the row stays, off, with this line under it. */
      readonly unavailable?: string;
    }
  | { readonly kind: "heading"; readonly label: string }
  | { readonly kind: "separator" }
  | { readonly kind: "theme" };

export type MenuId = "file" | "go" | "help" | "view" | "window";

export type Menu = {
  readonly id: MenuId;
  readonly items: readonly MenuItem[];
  readonly label: string;
};

/** Which panes show now, so the View menu says Hide or Show. */
export type PanesShown = {
  readonly bottom: boolean;
  readonly panel: boolean;
  readonly rail: boolean;
};

export type MenuContext = {
  /** The person has a Personal Workspace, so Go lists it. */
  readonly hasPersonal: boolean;
  readonly recentSessions: readonly RecentSession[];
  readonly shown: PanesShown;
  readonly workspaceId: string;
};

/** The number of recent Sessions the Go menu lists. */
export const RECENT_LIMIT = 5;

const SEPARATOR: MenuItem = { kind: "separator" };

const command = (id: CommandId, label?: string): MenuItem => ({
  id,
  keys: commandOf(id).keys,
  kind: "command",
  label: label ?? commandOf(id).label,
});

const toggle = (id: CommandId, shown: boolean, noun: string): MenuItem =>
  command(id, `${shown ? "Hide" : "Show"} ${noun}`);

/** Why a screen cannot run a menu's command; absent when it can. */
type Off = string | undefined;

/** The item, off with `reason` when the screen cannot run it. */
const offWhen = (item: MenuItem, reason: Off): MenuItem =>
  reason === undefined || item.kind !== "command"
    ? item
    : { ...item, unavailable: reason };

/** Where the File items work: a Project or a Workspace page, which name the Workspace to create in. */
const CREATE_OFF = "Open a Project or a Workspace page to create here.";

/** Where the right panel, its tabs and the Window items work. */
const PROJECT_OFF = "Open a Project to use this.";

const offOutside = (
  screen: Screen,
  kinds: readonly Screen["kind"][],
  reason: string,
): Off => (kinds.includes(screen.kind) ? undefined : reason);

const heading = (label: string): MenuItem => ({ kind: "heading", label });

const link = (id: CommandId, href: string): MenuItem => ({
  href,
  keys: commandOf(id).keys,
  kind: "link",
  label: commandOf(id).label,
});

const recentLink = ({ href, title }: RecentSession): MenuItem => ({
  href,
  keys: [],
  kind: "link",
  label: title,
});

const fileMenu = (screen: Screen): Menu => {
  const off = offOutside(screen, ["project", "workspace"], CREATE_OFF);
  return {
    id: "file",
    items: [
      command("new-session"),
      command("new-loose-session"),
      command("new-goal"),
      command("new-agent"),
      command("new-routine"),
    ].map((item) => offWhen(item, off)),
    label: "File",
  };
};

const viewMenu = (screen: Screen, shown: PanesShown): Menu => {
  const off = offOutside(screen, ["project"], PROJECT_OFF);
  return {
    id: "view",
    items: [
      toggle("toggle-rail", shown.rail, "sidebar"),
      offWhen(toggle("toggle-panel", shown.panel, "right panel"), off),
      toggle("toggle-bottom", shown.bottom, "bottom panel"),
      SEPARATOR,
      offWhen(command("tab-home", "Show Home tab"), off),
      offWhen(command("tab-automation", "Show Automation tab"), off),
      offWhen(command("tab-settings", "Show Settings tab"), off),
      SEPARATOR,
      { kind: "theme" },
    ],
    label: "View",
  };
};

const goMenu = (screen: Screen, context: MenuContext): Menu => {
  const workspace = workspaceHref(context.workspaceId);
  const recent = context.recentSessions.slice(0, RECENT_LIMIT).map(recentLink);
  return {
    id: "go",
    items: [
      command("go-projects"),
      ...(context.hasPersonal ? [command("go-personal")] : []),
      command("go-needs-you"),
      ...(recent.length === 0
        ? []
        : [SEPARATOR, heading("Recent Sessions"), ...recent]),
      SEPARATOR,
      link("go-inbox", `${workspace}/inbox`),
      link("go-goals", `${workspace}/goals`),
      link("go-agents", `${workspace}/agents`),
      link("go-routines", `${workspace}/routines`),
      SEPARATOR,
      command("go-back"),
      command("go-forward"),
    ],
    label: "Go",
  };
};

const windowMenu = (screen: Screen): Menu => {
  const off = offOutside(screen, ["project"], PROJECT_OFF);
  return {
    id: "window",
    items: [
      command("go-composer"),
      command("go-sessions"),
      command("focus-terminal"),
    ].map((item) => offWhen(item, off)),
    label: "Window",
  };
};

const helpMenu = (): Menu => ({
  id: "help",
  items: [
    command("shortcuts"),
    command("launcher"),
    SEPARATOR,
    command("about"),
  ],
  label: "Help",
});

/**
 * The context menus of a screen, left to right: the same five menus and
 * rows on every screen, so the bar never shifts under the pointer. A row
 * the screen cannot run stays, off, saying why (a Project's right panel
 * outside a Project, File outside a Project or Workspace page).
 */
export const menusFor = (
  screen: Screen,
  context: MenuContext,
): readonly Menu[] => [
  fileMenu(screen),
  viewMenu(screen, context.shown),
  goMenu(screen, context),
  windowMenu(screen),
  helpMenu(),
];

/** The items of the Maia menu, the same on every screen. */
export const maiaMenu = (): readonly MenuItem[] => [
  command("about"),
  { href: settingsHref(), keys: [], kind: "link", label: "Settings" },
  command("shortcuts"),
  SEPARATOR,
  command("sign-out"),
];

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
  view: ["toggle-rail", "toggle-panel", "toggle-bottom", "launcher"],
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

const COMMAND_IDS: ReadonlySet<string> = new Set(COMMANDS.keys());

/** Whether a shell sent an id of the table. */
export const isCommandId = (id: string): id is CommandId => COMMAND_IDS.has(id);
