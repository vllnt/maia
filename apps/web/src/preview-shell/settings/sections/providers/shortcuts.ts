/**
 * The keyboard shortcuts as Settings lists them, generated from the key maps
 * the app binds, plus the keys available inside the picker. `Mod` is Cmd on
 * macOS and Ctrl elsewhere.
 */

import { PICKER_SHORTCUTS } from "../../../frame";
import { COMMANDS, shortcutGroupsOf } from "../../../topbar";

export type Shortcut = {
  readonly action: string;
  /** Where the key works, or what else it does. */
  readonly detail?: string;
  /** Alternatives that do the same: `Alt+E` and `Alt+Shift+E`. A combo is `Mod+K`; a sequence is `G then N`. */
  readonly keys: readonly string[];
};

export type ShortcutGroup = {
  readonly id: string;
  /** What holds for every key of the group. */
  readonly note?: string;
  readonly shortcuts: readonly Shortcut[];
  readonly title: string;
};

const MODIFIERS: ReadonlySet<string> = new Set(["Alt", "Ctrl", "Mod", "Shift"]);

/** A command's keys as one combo: held together with `+`, or a sequence with `then`. */
export const comboOf = (keys: readonly string[]): string =>
  keys.some((key) => MODIFIERS.has(key)) ? keys.join("+") : keys.join(" then ");

/**
 * Every shortcut the app binds, by area: the command table's groups with New
 * Session as it works here (`N` in a browser, Mod+N in the Desktop app), then
 * the picker's chords.
 */
export const shortcutGroupsFor = (
  newSessionKeys: readonly string[],
): readonly ShortcutGroup[] => [
  ...shortcutGroupsOf(COMMANDS, newSessionKeys)
    .filter(({ rows }) => rows.length > 0)
    .map(({ area, rows }): ShortcutGroup => ({
      id: area.toLowerCase(),
      shortcuts: rows.map(({ keys, label }) => ({
        action: label,
        keys: [comboOf(keys)],
      })),
      title: area,
    })),
  PICKER_SHORTCUTS,
];

export type ShortcutTab = string;

/** The tabs of the list: every group together, then one tab per group. */
export const shortcutTabsOf = (
  groups: readonly ShortcutGroup[],
): readonly { readonly id: ShortcutTab; readonly title: string }[] => [
  { id: "all", title: "All" },
  ...groups.map(({ id, title }) => ({ id, title })),
];

/** The tab a value names among the groups; All for a value that names none. */
export const tabOf = (
  value: string,
  groups: readonly ShortcutGroup[],
): ShortcutTab => (groups.some(({ id }) => id === value) ? value : "all");

const matches = (shortcut: Shortcut, needle: string): boolean =>
  [shortcut.action, shortcut.detail ?? "", ...shortcut.keys]
    .join(" ")
    .toLowerCase()
    .includes(needle);

/**
 * The groups a tab and a search leave: the tab picks groups, the search keeps
 * the shortcuts whose action, detail or keys contain the words. A group with a
 * note and no keys stays when its title or note contains them.
 */
export const filterGroups = (
  groups: readonly ShortcutGroup[],
  tab: ShortcutTab,
  query: string,
): readonly ShortcutGroup[] => {
  const needle = query.trim().toLowerCase();
  return groups
    .filter(({ id }) => tab === "all" || id === tab)
    .flatMap((group) => {
      if (needle === "") return [group];
      const shortcuts = group.shortcuts.filter((shortcut) =>
        matches(shortcut, needle),
      );
      const noted =
        group.note !== undefined &&
        `${group.title} ${group.note}`.toLowerCase().includes(needle);
      return shortcuts.length > 0 || noted ? [{ ...group, shortcuts }] : [];
    });
};

/** The number of shortcuts the groups hold. */
export const shortcutCount = (groups: readonly ShortcutGroup[]): number =>
  groups.reduce((total, { shortcuts }) => total + shortcuts.length, 0);

/** A combo as steps of keys pressed together: `G then N` is two steps, `Mod+K` one. */
export const parseCombo = (combo: string): readonly (readonly string[])[] =>
  combo
    .split(" then ")
    .map((step) => step.split("+").filter((key) => key !== ""));

const ARROWS: ReadonlyMap<string, string> = new Map([
  ["Down", "↓"],
  ["Left", "←"],
  ["Right", "→"],
  ["Up", "↑"],
]);

/** What a key looks like on the person's keyboard: ⌘ and ⌥ on a Mac, words elsewhere. */
export const keyLabel = (key: string, apple: boolean): string => {
  if (key === "Mod") return apple ? "⌘" : "Ctrl";
  if (key === "Alt") return apple ? "⌥" : "Alt";
  if (key === "Shift") return apple ? "⇧" : "Shift";
  return ARROWS.get(key) ?? key;
};

/** Whether a `navigator.platform` value is an Apple one. */
export const isApplePlatform = (platform: string): boolean =>
  /Mac|iPhone|iPad|iPod/u.test(platform);
