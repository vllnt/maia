import { describe, expect, it } from "vitest";

import { keyBindingsOf, type KeyPress, resolveKey } from "../../frame";

import {
  type CommandId,
  commandOf,
  COMMANDS,
  formatShortcut,
  goIds,
  isCommandId,
  isTool,
  nativeMenusOf,
  TOOL_PANES,
} from "./menus";

describe("formatShortcut", () => {
  it("prints a chord with glyphs on macOS and with names elsewhere", () => {
    expect(formatShortcut(["Mod", "K"], true)).toBe("⌘K");
    expect(formatShortcut(["Mod", "K"], false)).toBe("Ctrl+K");
    expect(formatShortcut(["Mod", "["], true)).toBe("⌘[");
    expect(formatShortcut(["Ctrl", "`"], true)).toBe("⌃`");
    expect(formatShortcut(["Ctrl", "`"], false)).toBe("Ctrl+`");
  });

  it("prints a sequence of plain keys with spaces on every platform", () => {
    expect(formatShortcut(["G", "P"], true)).toBe("G P");
    expect(formatShortcut(["G", "P"], false)).toBe("G P");
  });

  it("prints a single key as it is and nothing for no keys", () => {
    expect(formatShortcut(["N"], false)).toBe("N");
    expect(formatShortcut(["?"], true)).toBe("?");
    expect(formatShortcut([], true)).toBe("");
  });
});

/** The page's own keys (the Inbox's, a focused row's): they win over the frame's where both use one. */
const PAGE_KEYS = new Set(
  [...COMMANDS.keys()].filter(
    (id) => id.startsWith("inbox-") || id.startsWith("row-"),
  ),
);

const printedOf = (ids: readonly CommandId[]) =>
  ids.map((id) => commandOf(id).keys.join("+")).filter((keys) => keys !== "");

describe("COMMANDS", () => {
  const all = [...COMMANDS.values()];

  it("gives no two commands of one scope the same shortcut", () => {
    const ids = [...COMMANDS.keys()];
    [
      ids.filter((id) => PAGE_KEYS.has(id)),
      ids.filter((id) => !PAGE_KEYS.has(id)),
    ].forEach((scope) => {
      const printed = printedOf(scope);
      expect(new Set(printed).size).toBe(printed.length);
    });
  });

  it("shares a key between the page and the frame only for Done and Pin, which the Diff and Pull request tools also use", () => {
    const ids = [...COMMANDS.keys()];
    const frame = new Set(printedOf(ids.filter((id) => !PAGE_KEYS.has(id))));
    expect(
      ids.filter(
        (id) => PAGE_KEYS.has(id) && frame.has(printedOf([id])[0] ?? ""),
      ),
    ).toEqual(["inbox-done", "row-pin"]);
  });

  it("gives every command a label", () => {
    expect(all.filter(({ label }) => label.trim() === "")).toEqual([]);
  });

  it("falls back to the id for a command the table lacks", () => {
    expect(commandOf("nope" as never)).toEqual({ keys: [], label: "nope" });
  });
});

const idsOf = (items: readonly { readonly id: string }[]) =>
  items.map(({ id }) => id);

describe("a shell's native menu bar", () => {
  it("lists what a person creates in File, a Session with no Project included", () => {
    expect(idsOf(nativeMenusOf().file)).toEqual([
      "new-session",
      "new-loose-session",
      "new-goal",
      "new-agent",
      "new-routine",
    ]);
  });

  it("lists exactly every go-* id of the table in Go, Back and Forward last", () => {
    const go = idsOf(nativeMenusOf().go);
    expect(go.toSorted()).toEqual(
      [...COMMANDS.keys()].filter((id) => id.startsWith("go-")).toSorted(),
    );
    expect(go.slice(-2)).toEqual(["go-back", "go-forward"]);
    expect(goIds()).toEqual(go);
  });

  it("names and keys every row as the command table does", () => {
    const rows = Object.values(nativeMenusOf()).flat();
    expect(rows.length).toBeGreaterThan(0);
    rows.forEach(({ id, keys, label }) => {
      expect(isCommandId(id)).toBe(true);
      if (!isCommandId(id)) return;
      expect({ keys, label }).toEqual(
        id === "settings"
          ? { ...commandOf(id), keys: ["Mod", ","] }
          : commandOf(id),
      );
    });
    expect(new Set(idsOf(rows)).size).toBe(rows.length);
  });

  it("runs no id the table lacks", () => {
    expect(isCommandId("new-session")).toBe(true);
    expect(isCommandId("page:new-session")).toBe(false);
    expect(isCommandId("delete-everything")).toBe(false);
  });
});

/** The frame's key map, read from the command table as the frame reads it. */
const KEYS = keyBindingsOf(COMMANDS);

const press = (key: string, extra: Partial<KeyPress> = {}): KeyPress => ({
  altKey: false,
  at: 1000,
  ctrlKey: false,
  inTextField: false,
  key,
  metaKey: false,
  ...extra,
});

const actionOf = (key: string, extra: Partial<KeyPress> = {}) =>
  resolveKey({}, press(key, extra), KEYS).action;

/** Each tool's key and the pane it opens or focuses. */
const TOOL_KEYS = [
  ["b", "browser"],
  ["t", "terminal"],
  ["f", "files"],
  ["d", "changes"],
  ["p", "pullRequest"],
  ["l", "linkedPullRequests"],
] as const;

describe("the tools' keys", () => {
  it("opens each tool's pane with its single key", () => {
    TOOL_KEYS.forEach(([key, pane]) => {
      const action = actionOf(key);
      expect(action !== undefined && isTool(action)).toBe(true);
      if (action === undefined || !isTool(action)) return;
      expect(TOOL_PANES[action]).toBe(pane);
    });
  });

  it("does nothing inside a text field, with a modifier held, or for Device", () => {
    TOOL_KEYS.forEach(([key]) => {
      expect(actionOf(key, { inTextField: true })).toBeUndefined();
      expect(actionOf(key, { altKey: true })).toBeUndefined();
    });
    expect(actionOf("v")).toBeUndefined();
  });

  it("toggles the right panel with Mod+\\ (and ] as before), the bottom one with Mod+J, and maximizes with Mod+Shift+M", () => {
    expect(actionOf("\\", { metaKey: true })).toBe("toggle-panel");
    expect(actionOf("]")).toBe("toggle-panel");
    expect(actionOf("j", { ctrlKey: true })).toBe("toggle-bottom");
    expect(actionOf("M", { metaKey: true, shiftKey: true })).toBe(
      "toggle-maximize",
    );
  });
});

it("keeps Settings reachable by a G chord and Mod+comma where delivered", () => {
  const pending = resolveKey({}, press("g"), KEYS).state;
  expect(resolveKey(pending, press(","), KEYS).action).toBe("settings");
  expect(actionOf(",", { metaKey: true })).toBe("settings");
});

it("keeps every native menu key within Desktop's 8-char limit and resolves arrow region jumps", () => {
  const rows = Object.values(nativeMenusOf()).flat();
  rows.forEach(({ keys }) => {
    expect(keys.length).toBeLessThanOrEqual(4);
    keys.forEach((key) => {
      expect(key.length).toBeGreaterThanOrEqual(1);
      expect(key.length).toBeLessThanOrEqual(8);
    });
  });
  const pending = resolveKey({}, press("g"), KEYS).state;
  expect(resolveKey(pending, press("ArrowRight"), KEYS).action).toBe(
    "go-next-region",
  );
  expect(resolveKey(pending, press("ArrowLeft"), KEYS).action).toBe(
    "go-previous-region",
  );
});
