import { describe, expect, it } from "vitest";

import {
  commandOf,
  COMMANDS,
  formatShortcut,
  goIds,
  isCommandId,
  maiaMenu,
  type Menu,
  type MenuContext,
  type MenuItem,
  menusFor,
  nativeMenusOf,
  RECENT_LIMIT,
} from "./menus";
import type { Screen } from "./route";

const W = "/preview/w/maia-labs";

const session = (id: string) => ({
  href: `${W}/p/pantry/s/${id}`,
  id,
  title: `Session ${id}`,
});

const CONTEXT: MenuContext = {
  hasPersonal: true,
  recentSessions: ["a", "b", "c", "d", "e", "f", "g"].map(session),
  shown: { bottom: false, panel: true, rail: true },
  workspaceId: "maia-labs",
};

const PROJECT: Screen = { kind: "project", projectId: "pantry" };
const WORKSPACE: Screen = { kind: "workspace" };
const SETTINGS: Screen = { kind: "settings" };
const OTHER: Screen = { kind: "other" };

const menuOf = (menus: readonly Menu[], id: Menu["id"]) =>
  menus.find((menu) => menu.id === id);

const labelsOf = (items: readonly MenuItem[]) =>
  items.flatMap((item) => ("label" in item ? [item.label] : []));

const viewLabels = (shown: MenuContext["shown"]) =>
  labelsOf(
    menuOf(menusFor(PROJECT, { ...CONTEXT, shown }), "view")?.items ?? [],
  );

const SCREENS: readonly Screen[] = [PROJECT, WORKSPACE, SETTINGS, OTHER];

const allMenus = () => SCREENS.flatMap((screen) => menusFor(screen, CONTEXT));
const allItems = () => allMenus().flatMap(({ items }) => items);

/** The rows a screen turns off, each with its reason. */
const offOf = (screen: Screen) =>
  menusFor(screen, CONTEXT)
    .flatMap(({ items }) => items)
    .flatMap((item) =>
      item.kind === "command" && item.unavailable !== undefined
        ? [[item.label, item.unavailable]]
        : [],
    );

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

describe("menusFor", () => {
  it.each(SCREENS)(
    "lists the same five menus with the same rows on %o, so the bar never shifts",
    (screen) => {
      const menus = menusFor(screen, CONTEXT);
      expect(menus.map((menu) => menu.id)).toEqual([
        "file",
        "view",
        "go",
        "window",
        "help",
      ]);
      expect(menus.map(({ items }) => labelsOf(items))).toEqual(
        menusFor(PROJECT, CONTEXT).map(({ items }) => labelsOf(items)),
      );
    },
  );

  it("turns off what a screen cannot run and says why, and turns nothing off in a Project", () => {
    expect(offOf(PROJECT)).toEqual([]);
    expect(Object.fromEntries(offOf(WORKSPACE))).toEqual({
      ["Focus chat"]: "Open a Project to use this.",
      ["Focus terminal"]: "Open a Project to use this.",
      ["Focus the panel"]: "Open a Project to use this.",
      ["Hide right panel"]: "Open a Project to use this.",
      ["Show Automation tab"]: "Open a Project to use this.",
      ["Show Home tab"]: "Open a Project to use this.",
      ["Show Settings tab"]: "Open a Project to use this.",
    });
    const settings = Object.fromEntries(offOf(SETTINGS));
    expect(settings["New Session"]).toBe(
      "Open a Project or a Workspace page to create here.",
    );
    expect(offOf(SETTINGS)).toHaveLength(12);
    expect(offOf(OTHER)).toEqual(offOf(SETTINGS));
  });

  it("starts File with what a person creates, a Session with no Project included", () => {
    const file = menuOf(menusFor(PROJECT, CONTEXT), "file");
    expect(labelsOf(file?.items ?? [])).toEqual([
      "New Session",
      "New Session (no Project)",
      "New goal",
      "New Agent",
      "New Routine",
    ]);
  });

  it("says Hide or Show for each pane from what shows now", () => {
    expect(
      viewLabels({ bottom: false, panel: true, rail: true }).slice(0, 3),
    ).toEqual(["Hide sidebar", "Hide right panel", "Show bottom panel"]);
    expect(
      viewLabels({ bottom: true, panel: false, rail: false }).slice(0, 3),
    ).toEqual(["Show sidebar", "Show right panel", "Hide bottom panel"]);
  });

  it("offers the right panel and its tabs in a Project only", () => {
    const projectView = labelsOf(
      menuOf(menusFor(PROJECT, CONTEXT), "view")?.items ?? [],
    );
    const workspaceView = labelsOf(
      menuOf(menusFor(WORKSPACE, CONTEXT), "view")?.items ?? [],
    );
    expect(projectView).toContain("Show Home tab");
    expect(projectView).toContain("Show Settings tab");
    // A Workspace page keeps the rows, off with a reason (see above).
    expect(workspaceView).toEqual(projectView);
  });

  it("ends View with the theme choice on every screen", () => {
    const last = SCREENS.map((screen) =>
      menuOf(menusFor(screen, CONTEXT), "view")?.items.at(-1),
    );
    expect(last).toEqual(SCREENS.map(() => ({ kind: "theme" })));
  });

  it("lists the first recent Sessions under a heading in Go", () => {
    const go = menuOf(menusFor(PROJECT, CONTEXT), "go")?.items ?? [];
    const recent = go.filter(
      (item) => item.kind === "link" && item.href.includes("/s/"),
    );
    expect(recent).toHaveLength(RECENT_LIMIT);
    expect(recent[0]).toEqual({
      href: `${W}/p/pantry/s/a`,
      keys: [],
      kind: "link",
      label: "Session a",
    });
    expect(go).toContainEqual({ kind: "heading", label: "Recent Sessions" });
  });

  it("leaves out the heading when there are no recent Sessions", () => {
    const go =
      menuOf(menusFor(PROJECT, { ...CONTEXT, recentSessions: [] }), "go")
        ?.items ?? [];
    expect(go.some((item) => item.kind === "heading")).toBe(false);
  });

  it("links Goals, Agents and Routines under the Workspace", () => {
    const go = menuOf(menusFor(WORKSPACE, CONTEXT), "go")?.items ?? [];
    const hrefOf = (label: string) =>
      go.find((item) => item.kind === "link" && item.label === label);
    expect(hrefOf("Goals")).toMatchObject({
      href: `${W}/goals`,
      keys: ["G", "G"],
    });
    expect(hrefOf("Agents")).toMatchObject({ href: `${W}/agents` });
    expect(hrefOf("Routines")).toMatchObject({ href: `${W}/routines` });
  });

  it("points Agents at the Workspace's Agents page inside a Project too", () => {
    const go = menuOf(menusFor(PROJECT, CONTEXT), "go")?.items ?? [];
    expect(
      go.find((item) => item.kind === "link" && item.label === "Agents"),
    ).toMatchObject({ href: `${W}/agents` });
  });

  it("lists Personal in Go, with the shortcut that jumps there", () => {
    const go = menuOf(menusFor(PROJECT, CONTEXT), "go")?.items ?? [];
    expect(
      go.find((item) => item.kind === "command" && item.label === "Personal"),
    ).toMatchObject({ id: "go-personal", keys: ["G", "M"] });
  });

  it("leaves Personal out of Go when the person has no Personal Workspace", () => {
    const go =
      menuOf(menusFor(PROJECT, { ...CONTEXT, hasPersonal: false }), "go")
        ?.items ?? [];
    expect(labelsOf(go)).not.toContain("Personal");
  });

  it("prints the Personal shortcut as a sequence on every platform", () => {
    expect(formatShortcut(commandOf("go-personal").keys, true)).toBe("G M");
    expect(formatShortcut(commandOf("go-personal").keys, false)).toBe("G M");
  });

  it("ends Go with Back and Forward", () => {
    const go = menuOf(menusFor(PROJECT, CONTEXT), "go")?.items ?? [];
    expect(labelsOf(go).slice(-2)).toEqual(["Back", "Forward"]);
  });

  it("gives the Window menu the three places to focus", () => {
    const window_ = menuOf(menusFor(PROJECT, CONTEXT), "window");
    expect(labelsOf(window_?.items ?? [])).toEqual([
      "Focus chat",
      "Focus the panel",
      "Focus terminal",
    ]);
  });

  it("carries the table's shortcut on every command", () => {
    const wrong = allItems().filter(
      (item) =>
        item.kind === "command" &&
        item.keys.join("+") !== commandOf(item.id).keys.join("+"),
    );
    expect(wrong).toEqual([]);
  });

  it("never starts or ends a menu with a separator or doubles one", () => {
    const bad = allMenus().filter(({ items }) =>
      items.some(
        (item, index) =>
          item.kind === "separator" &&
          (index === 0 ||
            index === items.length - 1 ||
            items[index + 1]?.kind === "separator"),
      ),
    );
    expect(bad).toEqual([]);
  });
});

describe("maiaMenu", () => {
  it("lists About, Settings, Keyboard shortcuts and Sign out", () => {
    expect(labelsOf(maiaMenu())).toEqual([
      "About Maia",
      "Settings",
      "Keyboard shortcuts",
      "Sign out",
    ]);
  });

  it("links Settings to the Settings page", () => {
    expect(maiaMenu()).toContainEqual({
      href: "/preview/settings",
      keys: [],
      kind: "link",
      label: "Settings",
    });
  });

  it("keeps Sign out last, after a separator", () => {
    const items = maiaMenu();
    expect(items.at(-1)).toMatchObject({ id: "sign-out", kind: "command" });
    expect(items.at(-2)).toEqual({ kind: "separator" });
  });
});

const idsOf = (items: readonly { readonly id: string }[]) =>
  items.map(({ id }) => id);

describe("a shell's native menu bar", () => {
  it("lists exactly the File rows of the page's File menu", () => {
    const file = menusFor({ kind: "workspace" }, CONTEXT).find(
      ({ id }) => id === "file",
    );
    const rows = (file?.items ?? []).flatMap((item) =>
      item.kind === "command" ? [item.id] : [],
    );
    expect(idsOf(nativeMenusOf().file)).toEqual(rows);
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
