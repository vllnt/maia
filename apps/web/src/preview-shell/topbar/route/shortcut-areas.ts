import { type CommandId, commandOf } from "../model";

/**
 * Where each command with keys sits when a list prints the key map: the
 * shortcut sheet (`?`) and Settings › Keyboard shortcuts read these groups,
 * built from the one command table, so neither keeps its own list.
 */

export type ShortcutArea =
  "Composer" | "Inbox" | "Navigate" | "Panes" | "Sessions";

/** Where each command with keys sits. */
const AREA_OF: ReadonlyMap<CommandId, ShortcutArea> = new Map<
  CommandId,
  ShortcutArea
>([
  ["answer-pick", "Sessions"],
  ["composer-background", "Composer"],
  ["composer-leave", "Composer"],
  ["composer-newline", "Composer"],
  ["focus-terminal", "Panes"],
  ["go-agents", "Navigate"],
  ["go-back", "Navigate"],
  ["go-composer", "Sessions"],
  ["go-forward", "Navigate"],
  ["go-goals", "Navigate"],
  ["go-inbox", "Navigate"],
  ["go-needs-you", "Sessions"],
  ["go-next-region", "Navigate"],
  ["go-personal", "Navigate"],
  ["go-previous-region", "Navigate"],
  ["go-projects", "Navigate"],
  ["go-routines", "Navigate"],
  ["go-sessions", "Sessions"],
  ["inbox-done", "Inbox"],
  ["inbox-next", "Inbox"],
  ["inbox-open", "Inbox"],
  ["inbox-previous", "Inbox"],
  ["inbox-snooze", "Inbox"],
  ["inbox-unread", "Inbox"],
  ["launcher", "Navigate"],
  ["new-session", "Sessions"],
  ["new-session-pick", "Sessions"],
  ["open-in-editor", "Sessions"],
  ["row-archive", "Sessions"],
  ["row-peek", "Sessions"],
  ["row-pin", "Sessions"],
  ["row-rename", "Sessions"],
  ["settings", "Navigate"],
  ["shortcuts", "Panes"],
  ["toggle-bottom", "Panes"],
  ["toggle-maximize", "Panes"],
  ["toggle-panel", "Panes"],
  ["toggle-rail", "Panes"],
  ["toggle-session", "Panes"],
  ["tool-browser", "Panes"],
  ["tool-diff", "Panes"],
  ["tool-files", "Panes"],
  ["tool-linked-pull-requests", "Panes"],
  ["tool-pull-request", "Panes"],
  ["tool-terminal", "Panes"],
]);

const AREAS: readonly ShortcutArea[] = [
  "Navigate",
  "Sessions",
  "Composer",
  "Panes",
  "Inbox",
];

export type ShortcutRow = {
  readonly id: CommandId;
  readonly keys: readonly string[];
  readonly label: string;
};

/** The groups of a printed key map, in the table's order, from every command that has keys. */
export const shortcutGroupsOf = (
  commands: Iterable<
    readonly [
      CommandId,
      { readonly keys: readonly string[]; readonly label: string },
    ]
  >,
  newSessionKeys: readonly string[],
) => {
  const rows = [...commands].flatMap(([id, { keys, label }]) => {
    const area = AREA_OF.get(id);
    const shown = id === "new-session" ? newSessionKeys : keys;
    return area === undefined || shown.length === 0
      ? []
      : [{ area, row: { id, keys: shown, label } }];
  });
  return AREAS.map((area) => ({
    area,
    rows: rows.filter((each) => each.area === area).map(({ row }) => row),
  }));
};

/** Every command with keys that no group holds: none, or the lists drifted from the table. */
export const unplacedCommandsOf = (
  commands: Iterable<
    readonly [CommandId, { readonly keys: readonly string[] }]
  >,
) =>
  [...commands]
    .filter(([id, { keys }]) => keys.length > 0 && !AREA_OF.has(id))
    .map(([id]) => id);

/**
 * New Session's keys as they work here: browsers keep Mod+N for a new
 * window, so the page answers `N`; the Desktop app hands Mod+N over.
 */
export const newSessionKeysOf = (desktop: boolean): readonly string[] =>
  desktop ? ["Mod", "N"] : commandOf("new-session").keys;
