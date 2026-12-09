import { describe, expect, it } from "vitest";

import { keyBindingsOf, type KeyPress, resolveKey } from "../frame";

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
  toolsMenuOf,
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
      expect({ keys, label }).toEqual(commandOf(id));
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

describe("the right dock's Tools menu", () => {
  it("lists exactly the seven tools, in order, with Device turned off, then the layout commands", () => {
    const menu = toolsMenuOf(() => {
      // The next test runs the rows.
    }, false);
    expect(menu.tools.map(({ label }) => label)).toEqual([
      "Browser",
      "Terminal",
      "Files",
      "Diff",
      "Pull request",
      "Linked pull requests",
      "Device",
    ]);
    expect(
      menu.tools.filter(({ disabled }) => disabled).map(({ id }) => id),
    ).toEqual(["tool-device"]);
    expect(menu.layout.map(({ label }) => label)).toEqual([
      "Maximize panel",
      "Toggle bottom panel",
      "Toggle right panel",
    ]);
  });

  it("names and keys every row as the command table does and runs it through the frame's runner", () => {
    const ran: CommandId[] = [];
    const menu = toolsMenuOf((id) => {
      ran.push(id);
    }, true);
    const rows = [...menu.tools, ...menu.layout];
    rows.forEach(({ id, label, run, shortcut }) => {
      const command = commandOf(id as CommandId);
      expect({ label, shortcut }).toEqual({
        label: command.label,
        shortcut: formatShortcut(command.keys, true),
      });
      run();
    });
    expect(ran).toEqual(rows.map(({ id }) => id));
    expect(menu.layout.map(({ shortcut }) => shortcut)).toEqual([
      "⌘⇧M",
      "⌘J",
      "⌘\\",
    ]);
  });
});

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
