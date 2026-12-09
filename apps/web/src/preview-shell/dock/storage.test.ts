import { describe, expect, it } from "vitest";

import { defaultLayoutOf, type DockLayout } from "./layout";
import {
  DOCK_STORAGE_KEY,
  layoutFrom,
  type LayoutStorage,
  readLayout,
  SESSION_DOCK_STORAGE_KEY,
  SESSION_TABS_KEPT,
  writeLayout,
} from "./storage";

const PROJECT_DEFAULT = defaultLayoutOf("project");
const SESSION_DEFAULT = defaultLayoutOf("session");

const STORED: DockLayout = {
  bottom: { active: "usage", collapsed: false, panes: ["usage"] },
  maximized: "bottom",
  right: {
    active: "github",
    collapsed: false,
    panes: ["home", "automation", "github", "settings"],
  },
};

const SESSION_STORED: DockLayout = {
  bottom: { active: "logs", collapsed: false, panes: ["terminal", "logs"] },
  right: {
    active: "changes",
    collapsed: false,
    panes: ["session", "changes", "files"],
  },
};

/** A storage stand-in over a Map, made fresh for each test. */
const memoryStorage = (
  entries: Readonly<Record<string, string>> = {},
): LayoutStorage & { readonly map: Map<string, string> } => {
  const map = new Map(Object.entries(entries));
  return {
    // A missing key reads as empty text, which falls back to the default as null does.
    getItem: (key) => map.get(key) ?? "",
    map,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
};

const refusing: LayoutStorage = {
  getItem: (): string => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
};

describe("layoutFrom", () => {
  it("drops a pane kind the dock no longer has, such as the old Sessions tab", () => {
    const layout = layoutFrom(
      {
        bottom: { panes: ["terminal"] },
        right: {
          active: "sessions",
          panes: ["sessions", "routines", "settings"],
        },
      },
      "project",
    );
    expect(layout.right).toEqual({
      active: "settings",
      collapsed: false,
      panes: ["settings", "home", "automation", "github"],
    });
  });

  it("reads a Project layout stored before the scopes without its Session panes", () => {
    const layout = layoutFrom(
      {
        bottom: {
          active: "logs",
          collapsed: false,
          panes: ["terminal", "logs"],
        },
        right: {
          active: "files",
          collapsed: false,
          panes: ["home", "automation", "github", "settings", "files"],
        },
      },
      "project",
    );
    expect(layout).toEqual({
      bottom: { collapsed: true, panes: [] },
      right: {
        active: "home",
        collapsed: false,
        panes: ["home", "automation", "github", "settings"],
      },
    });
  });

  it("adds GitHub and Automation to a layout stored before they existed, after the other tabs", () => {
    const layout = layoutFrom(
      {
        bottom: { panes: ["terminal", "logs"] },
        right: {
          active: "home",
          collapsed: false,
          panes: ["home", "settings"],
        },
      },
      "project",
    );
    expect(layout.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["home", "settings", "automation", "github"],
    });
  });

  it("drops the Page tab of a layout stored before Home took its pages in, and opens Home in its place", () => {
    const layout = layoutFrom(
      {
        right: {
          active: "page",
          collapsed: false,
          panes: ["settings", "home", "page", "automation", "github"],
        },
      },
      "project",
    );
    expect(layout.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["settings", "home", "automation", "github"],
    });
  });

  it("keeps GitHub in the bottom dock when a person moved it there", () => {
    const layout = layoutFrom(
      {
        bottom: { active: "github", panes: ["terminal", "github"] },
        right: { panes: ["home", "automation", "settings"] },
      },
      "project",
    );
    expect(layout.bottom.panes).toEqual(["github"]);
    expect(layout.right.panes).toEqual(["home", "automation", "settings"]);
  });

  it("keeps a valid stored layout of either scope", () => {
    expect(layoutFrom(STORED, "project")).toEqual(STORED);
    expect(layoutFrom(SESSION_STORED, "session")).toEqual(SESSION_STORED);
  });

  it("never gives a Session a Project tab, and brings back its Session tab", () => {
    const layout = layoutFrom(
      { right: { active: "home", collapsed: false, panes: ["home", "files"] } },
      "session",
    );
    expect(layout.right).toEqual({
      active: "files",
      collapsed: false,
      panes: ["files", "session"],
    });
  });

  it.each([
    ["nothing", undefined],
    ["a number", 3],
    ["an empty object", {}],
    ["docks without pane lists", { bottom: {}, right: { panes: "x" } }],
  ])("falls back to the scope's default for %s", (_, value) => {
    expect(layoutFrom(value, "project")).toEqual(PROJECT_DEFAULT);
    expect(layoutFrom(value, "session")).toEqual(SESSION_DEFAULT);
  });

  it("drops unknown and repeated panes and keeps a pane in both docks on the right", () => {
    const layout = layoutFrom(
      {
        bottom: {
          active: "files",
          collapsed: false,
          panes: ["files", "nope", "logs"],
        },
        right: {
          active: "session",
          collapsed: false,
          panes: ["session", "files", "files"],
        },
      },
      "session",
    );
    expect(layout.right.panes).toEqual(["session", "files"]);
    expect(layout.bottom).toEqual({
      active: "logs",
      collapsed: false,
      panes: ["logs"],
    });
  });

  it("folds a stored empty dock and drops a maximize on a folded dock", () => {
    const layout = layoutFrom(
      {
        bottom: { collapsed: false, panes: [] },
        maximized: "bottom",
        right: STORED.right,
      },
      "project",
    );
    expect(layout.bottom).toEqual({ collapsed: true, panes: [] });
    expect(layout.maximized).toBeUndefined();
  });

  it("brings back a pinned pane that neither dock holds", () => {
    const layout = layoutFrom(
      {
        bottom: { panes: ["settings"] },
        right: { active: "usage", collapsed: false, panes: ["usage"] },
      },
      "project",
    );
    expect(layout.right.panes).toEqual([
      "usage",
      "home",
      "automation",
      "github",
    ]);
    expect(layout.bottom.panes).toEqual(["settings"]);
    const empty = layoutFrom(
      { bottom: { panes: [] }, right: { panes: [] } },
      "project",
    );
    expect(empty.right).toEqual(PROJECT_DEFAULT.right);
  });

  it("takes the default fold for a missing flag and ignores an unknown maximize", () => {
    const layout = layoutFrom(
      {
        bottom: { panes: ["terminal"] },
        maximized: "left",
        right: { panes: ["session"] },
      },
      "session",
    );
    expect(layout.bottom.collapsed).toBe(true);
    expect(layout.right.collapsed).toBe(false);
    expect(layout.maximized).toBeUndefined();
  });
});

describe("readLayout and writeLayout", () => {
  it("round-trips a Project layout through its key, unchanged in shape", () => {
    const storage = memoryStorage();
    writeLayout(STORED, storage);
    expect(JSON.parse(storage.map.get(DOCK_STORAGE_KEY) ?? "")).toEqual(STORED);
    expect(readLayout(storage)).toEqual(STORED);
  });

  it("gives the scope's default with no storage, no entry or unreadable JSON", () => {
    expect(readLayout()).toEqual(PROJECT_DEFAULT);
    expect(readLayout(memoryStorage(), "s1")).toEqual(SESSION_DEFAULT);
    expect(readLayout(memoryStorage({ [DOCK_STORAGE_KEY]: "{oops" }))).toEqual(
      PROJECT_DEFAULT,
    );
    expect(
      readLayout(memoryStorage({ [SESSION_DOCK_STORAGE_KEY]: "{oops" }), "s1"),
    ).toEqual(SESSION_DEFAULT);
  });

  it("keeps each Session's layout, including placement, maximize, tab and fold", () => {
    const storage = memoryStorage();
    writeLayout({ ...SESSION_STORED, maximized: "right" }, storage, "a");
    const onB = {
      ...SESSION_STORED,
      right: { ...SESSION_STORED.right, active: "files" as const },
    };
    writeLayout(onB, storage, "b");
    const folded = {
      ...SESSION_STORED,
      right: { ...SESSION_STORED.right, collapsed: true },
    };
    writeLayout(folded, storage, "c");
    expect(readLayout(storage, "a").right).toEqual(SESSION_STORED.right);
    expect(readLayout(storage, "b").right.active).toBe("files");
    expect(readLayout(storage, "c").right.collapsed).toBe(true);
    expect(readLayout(storage, "a").right.collapsed).toBe(false);
    // A Session seen first opens on its Session tab, its panel open.
    expect(readLayout(storage, "new")).toEqual(SESSION_DEFAULT);
    expect(readLayout(storage, "a").maximized).toBe("right");
    expect(readLayout(storage, "a").bottom).toEqual(SESSION_STORED.bottom);
    // The Project layout is another key.
    expect(readLayout(storage)).toEqual(PROJECT_DEFAULT);
  });

  it("upgrades the old tab map without assigning its shared maximize to anyone", () => {
    const storage = memoryStorage({
      [SESSION_DOCK_STORAGE_KEY]: JSON.stringify({
        layout: { ...SESSION_STORED, maximized: "right" },
        tabs: { a: { active: "files", collapsed: true } },
      }),
    });
    expect(readLayout(storage, "fresh")).toEqual(SESSION_DEFAULT);
    writeLayout(SESSION_DEFAULT, storage, "fresh");
    expect(readLayout(storage, "a")).toEqual({
      ...SESSION_STORED,
      right: { ...SESSION_STORED.right, active: "files", collapsed: true },
    });
  });

  it("keeps another window's Session entry written since this one read", () => {
    const storage = memoryStorage();
    writeLayout(SESSION_STORED, storage, "mine");
    // Another window writes its Session before this one writes again.
    const other = memoryStorage(Object.fromEntries(storage.map));
    writeLayout(
      {
        ...SESSION_STORED,
        right: { ...SESSION_STORED.right, active: "files" },
      },
      other,
      "theirs",
    );
    storage.map.set(
      SESSION_DOCK_STORAGE_KEY,
      other.map.get(SESSION_DOCK_STORAGE_KEY) ?? "",
    );
    writeLayout(SESSION_STORED, storage, "mine");
    expect(readLayout(storage, "theirs").right.active).toBe("files");
  });

  it(`keeps the ${String(SESSION_TABS_KEPT)} Sessions seen last`, () => {
    const storage = memoryStorage();
    const onFiles = {
      ...SESSION_STORED,
      right: { ...SESSION_STORED.right, active: "files" as const },
    };
    Array.from({ length: SESSION_TABS_KEPT + 2 }, (_, index) => {
      writeLayout(onFiles, storage, `s${String(index)}`);
    });
    // Seen again: it moves last and stays.
    writeLayout(onFiles, storage, "s1");
    const stored: { readonly layouts: object } = JSON.parse(
      storage.map.get(SESSION_DOCK_STORAGE_KEY) ?? "",
    );
    expect(Object.keys(stored.layouts)).toHaveLength(SESSION_TABS_KEPT);
    expect(readLayout(storage, "s0").right.active).toBe("session");
    expect(readLayout(storage, "s1").right.active).toBe("files");
    expect(readLayout(storage, "s2").right.active).toBe("session");
  });

  it("survives a browser that refuses storage", () => {
    expect(readLayout(refusing)).toEqual(PROJECT_DEFAULT);
    expect(readLayout(refusing, "s1")).toEqual(SESSION_DEFAULT);
    expect(() => {
      writeLayout(STORED, refusing);
      writeLayout(SESSION_STORED, refusing, "s1");
    }).not.toThrow();
  });
});
