import { describe, expect, it } from "vitest";

import {
  commandOf,
  COMMANDS,
  formatShortcut,
  goIds,
  isCommandId,
  nativeMenusOf,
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

describe("COMMANDS", () => {
  const all = [...COMMANDS.values()];

  it("gives no two commands the same shortcut", () => {
    const printed = all
      .filter(({ keys }) => keys.length > 0)
      .map(({ keys }) => keys.join("+"));
    expect(new Set(printed).size).toBe(printed.length);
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
