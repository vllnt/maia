import { describe, expect, it } from "vitest";

import { FIELD_CHORDS } from "../../../frame";
import { COMMANDS, formatShortcut } from "../../../topbar";

import {
  comboOf,
  filterGroups,
  isApplePlatform,
  keyLabel,
  parseCombo,
  shortcutCount,
  shortcutGroupsFor,
  shortcutTabsOf,
  tabOf,
} from "./shortcuts";

const GROUPS = shortcutGroupsFor(["N"]);
const keysOf = (action: string) =>
  GROUPS.flatMap(({ shortcuts }) => shortcuts).find(
    (shortcut) => shortcut.action === action,
  )?.keys;

describe("parseCombo", () => {
  it("splits keys pressed together", () => {
    expect(parseCombo("Mod+Shift+Enter")).toEqual([["Mod", "Shift", "Enter"]]);
    expect(parseCombo("Alt+1…9")).toEqual([["Alt", "1…9"]]);
  });

  it("splits a sequence into steps", () => {
    expect(parseCombo("G then N")).toEqual([["G"], ["N"]]);
  });

  it("keeps a single key whole", () => {
    expect(parseCombo("Esc")).toEqual([["Esc"]]);
    expect(parseCombo("?")).toEqual([["?"]]);
    expect(parseCombo("[")).toEqual([["["]]);
  });
});

describe("keyLabel", () => {
  it("draws the modifiers the way each platform does", () => {
    expect(keyLabel("Mod", true)).toBe("⌘");
    expect(keyLabel("Mod", false)).toBe("Ctrl");
    expect(keyLabel("Alt", true)).toBe("⌥");
    expect(keyLabel("Alt", false)).toBe("Alt");
    expect(keyLabel("Shift", true)).toBe("⇧");
    expect(keyLabel("Shift", false)).toBe("Shift");
  });

  it("draws the arrows and leaves every other key as written", () => {
    expect(keyLabel("Up", false)).toBe("↑");
    expect(keyLabel("Left", true)).toBe("←");
    expect(keyLabel("Enter", false)).toBe("Enter");
    expect(keyLabel("K", true)).toBe("K");
  });
});

describe("isApplePlatform", () => {
  it("recognises the Apple platforms only", () => {
    expect(isApplePlatform("MacIntel")).toBe(true);
    expect(isApplePlatform("iPhone")).toBe(true);
    expect(isApplePlatform("Linux x86_64")).toBe(false);
    expect(isApplePlatform("Win32")).toBe(false);
    expect(isApplePlatform("")).toBe(false);
  });
});

describe("the shortcut list, generated from the key maps", () => {
  it("lists every command with keys in the command table, and nothing else", () => {
    const listed = GROUPS.filter(({ id }) => id !== "picker").flatMap(
      ({ shortcuts }) => shortcuts.map(({ action }) => action),
    );
    const bound = [...COMMANDS.values()]
      .filter(({ keys }) => keys.length > 0)
      .map(({ label }) => label);
    expect(listed.toSorted()).toEqual(bound.toSorted());
  });

  it("names the keys the app answers: N, Shift+N, the G jumps, Mod+K, Mod+Enter, Space, numbers", () => {
    expect(keysOf("New Session")).toEqual(["N"]);
    expect(keysOf("New Session in another Project")).toEqual(["Shift+N"]);
    expect(keysOf("Inbox")).toEqual(["G then I"]);
    expect(keysOf("Next that needs you")).toEqual(["G then N"]);
    expect(keysOf("Open the launcher")).toEqual(["Mod+K"]);
    expect(keysOf(COMMANDS.get("composer-background")?.label ?? "")).toEqual([
      "Mod+Enter",
    ]);
    expect(keysOf("Peek at the focused Session")).toEqual(["Space"]);
    expect(keysOf("Pick an answer by its number")).toEqual(["1…9"]);
  });

  it("shows New Session as it works in the Desktop app", () => {
    const desktop = shortcutGroupsFor(["Mod", "N"]).flatMap(
      ({ shortcuts }) => shortcuts,
    );
    expect(
      desktop.find(({ action }) => action === "New Session")?.keys,
    ).toEqual(["Mod+N"]);
  });

  it("lists each picker chord with its Alt+Shift fallback, from the picker's own map", () => {
    const picker = GROUPS.find(({ id }) => id === "picker");
    expect(
      picker?.shortcuts.slice(0, FIELD_CHORDS.length).map(({ keys }) => keys),
    ).toEqual(
      FIELD_CHORDS.map(({ letter, shiftOnly }) => [
        ...(shiftOnly === true ? [] : [`Alt+${letter}`]),
        `Alt+Shift+${letter}`,
      ]),
    );
    expect(keysOf("Open the picker at the effort")).toEqual(["Alt+Shift+E"]);
    expect(keysOf("Pick a numbered model from the focused model list")).toEqual(
      ["1…9"],
    );
    expect(keysOf("Step the executor")).toEqual(["Alt+X", "Alt+Shift+X"]);
    expect(picker?.note).toContain("Option");
  });

  it("writes keys as the menus print them: a chord with +, a sequence with then", () => {
    expect(comboOf(["Mod", "K"])).toBe("Mod+K");
    expect(comboOf(["G", "I"])).toBe("G then I");
    expect(formatShortcut(["Mod", "K"], false)).toBe("Ctrl+K");
    GROUPS.forEach(({ shortcuts }) => {
      const keys = shortcuts.flatMap((shortcut) => shortcut.keys);
      expect(
        keys.every((key) => parseCombo(key).every((step) => step.length > 0)),
      ).toBe(true);
    });
  });

  it("binds no browser-reserved combination", () => {
    const reserved = new Set([
      "Mod+N",
      "Mod+T",
      "Mod+W",
      "Mod+L",
      "Ctrl+Tab",
      "Mod+.",
      "Mod+1",
      "Alt+1",
    ]);
    const all = GROUPS.flatMap(({ shortcuts }) =>
      shortcuts.flatMap(({ keys }) => keys),
    );
    expect(all.filter((key) => reserved.has(key))).toEqual([]);
  });
});

describe("shortcutTabsOf and tabOf", () => {
  it("opens with All, then one tab per group in the order of the list", () => {
    expect(shortcutTabsOf(GROUPS).map(({ id }) => id)).toEqual([
      "all",
      ...GROUPS.map(({ id }) => id),
    ]);
  });

  it("reads a tab from its id and falls back to All", () => {
    expect(tabOf("composer", GROUPS)).toBe("composer");
    expect(tabOf("nope", GROUPS)).toBe("all");
    expect(tabOf("", GROUPS)).toBe("all");
  });
});

describe("filterGroups", () => {
  it("keeps every group for All and an empty search", () => {
    expect(filterGroups(GROUPS, "all", "")).toEqual(GROUPS);
    expect(filterGroups(GROUPS, "all", "   ")).toEqual(GROUPS);
  });

  it("keeps the one group of a tab", () => {
    expect(filterGroups(GROUPS, "inbox", "").map(({ id }) => id)).toEqual([
      "inbox",
    ]);
  });

  it("keeps the shortcuts whose action or keys hold the words, in any case", () => {
    const launcher = filterGroups(GROUPS, "all", "OPEN THE LAUNCHER");
    expect(launcher.map(({ id }) => id)).toEqual(["navigate"]);
    expect(shortcutCount(filterGroups(GROUPS, "all", "mod+enter"))).toBe(1);
  });

  it("searches inside the chosen tab alone", () => {
    expect(filterGroups(GROUPS, "composer", "launcher")).toEqual([]);
    expect(shortcutCount(filterGroups(GROUPS, "composer", "new line"))).toBe(1);
  });

  it("keeps a group with a note when the note matches", () => {
    const picker = filterGroups(GROUPS, "all", "option stays");
    expect(picker.map(({ id }) => id)).toEqual(["picker"]);
  });

  it("leaves nothing for words no shortcut holds", () => {
    expect(filterGroups(GROUPS, "all", "zzzz")).toEqual([]);
  });
});

describe("shortcutCount", () => {
  it("adds the shortcuts of every group", () => {
    expect(shortcutCount([])).toBe(0);
    expect(shortcutCount(GROUPS)).toBe(
      GROUPS.flatMap(({ shortcuts }) => shortcuts).length,
    );
  });
});
