import { describe, expect, it } from "vitest";

import { DEFAULT_LAYOUT, type DockLayout } from "./layout";
import {
  DOCK_STORAGE_KEY,
  layoutFrom,
  type LayoutStorage,
  readLayout,
  writeLayout,
} from "./storage";

const STORED: DockLayout = {
  bottom: { active: "logs", collapsed: false, panes: ["terminal", "logs"] },
  maximized: "bottom",
  right: {
    active: "files",
    collapsed: false,
    panes: ["home", "page", "automation", "github", "settings", "files"],
  },
};

/** A storage stand-in over a Map, made fresh for each test. */
const memoryStorage = (
  entries: Readonly<Record<string, string>> = {},
): LayoutStorage => {
  const map = new Map(Object.entries(entries));
  return {
    // A missing key reads as empty text, which falls back to the default as null does.
    getItem: (key) => map.get(key) ?? "",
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
    const layout = layoutFrom({
      bottom: { panes: ["terminal"] },
      right: {
        active: "sessions",
        panes: ["sessions", "routines", "settings"],
      },
    });
    expect(layout.right).toEqual({
      active: "settings",
      collapsed: false,
      panes: ["settings", "home", "page", "automation", "github"],
    });
  });

  it("adds Automation to a layout stored before it existed, after the other tabs", () => {
    const layout = layoutFrom({
      bottom: { panes: ["terminal", "logs"] },
      right: { active: "home", collapsed: false, panes: ["home", "settings"] },
    });
    expect(layout.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["home", "settings", "page", "automation", "github"],
    });
  });

  it("adds GitHub to a layout stored before it existed, after the other tabs", () => {
    const layout = layoutFrom({
      bottom: { panes: ["terminal", "logs"] },
      right: {
        active: "settings",
        collapsed: false,
        panes: ["home", "automation", "settings"],
      },
    });
    expect(layout.right).toEqual({
      active: "settings",
      collapsed: false,
      panes: ["home", "automation", "settings", "page", "github"],
    });
  });

  it("adds Page to a layout stored before it existed, after the other tabs", () => {
    const layout = layoutFrom({
      bottom: { panes: ["terminal", "logs"] },
      right: {
        active: "home",
        collapsed: false,
        panes: ["home", "automation", "github", "settings"],
      },
    });
    expect(layout.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["home", "automation", "github", "settings", "page"],
    });
  });

  it("keeps GitHub in the bottom dock when a person moved it there", () => {
    const layout = layoutFrom({
      bottom: { active: "github", panes: ["terminal", "github"] },
      right: { panes: ["home", "automation", "settings"] },
    });
    expect(layout.bottom.panes).toEqual(["terminal", "github"]);
    expect(layout.right.panes).toEqual([
      "home",
      "automation",
      "settings",
      "page",
    ]);
  });

  it("keeps a valid stored layout", () => {
    expect(layoutFrom(STORED)).toEqual(STORED);
  });

  it.each([
    ["nothing", undefined],
    ["a number", 3],
    ["an empty object", {}],
    ["docks without pane lists", { bottom: {}, right: { panes: "x" } }],
  ])("falls back to the default for %s", (_, value) => {
    expect(layoutFrom(value)).toEqual(DEFAULT_LAYOUT);
  });

  it("drops unknown and repeated panes and keeps a pane in both docks on the right", () => {
    const layout = layoutFrom({
      bottom: {
        active: "files",
        collapsed: false,
        panes: ["files", "nope", "logs"],
      },
      right: {
        active: "home",
        collapsed: false,
        panes: ["home", "files", "files"],
      },
    });
    expect(layout.right.panes).toEqual([
      "home",
      "files",
      "page",
      "automation",
      "github",
      "settings",
    ]);
    expect(layout.bottom).toEqual({
      active: "logs",
      collapsed: false,
      panes: ["logs"],
    });
  });

  it("folds a stored empty dock and drops a maximize on a folded dock", () => {
    const layout = layoutFrom({
      bottom: { collapsed: false, panes: [] },
      maximized: "bottom",
      right: STORED.right,
    });
    expect(layout.bottom).toEqual({ collapsed: true, panes: [] });
    expect(layout.maximized).toBeUndefined();
  });

  it("brings back a pinned pane that neither dock holds", () => {
    const layout = layoutFrom({
      bottom: { panes: ["terminal", "settings"] },
      right: { active: "files", collapsed: false, panes: ["files"] },
    });
    expect(layout.right.panes).toEqual([
      "files",
      "home",
      "page",
      "automation",
      "github",
    ]);
    expect(layout.bottom.panes).toEqual(["terminal", "settings"]);
    const empty = layoutFrom({ bottom: { panes: [] }, right: { panes: [] } });
    expect(empty.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["home", "page", "automation", "github", "settings"],
    });
  });

  it("takes the default fold for a missing flag and ignores an unknown maximize", () => {
    const layout = layoutFrom({
      bottom: { panes: ["terminal"] },
      maximized: "left",
      right: { panes: ["home"] },
    });
    expect(layout.bottom.collapsed).toBe(true);
    expect(layout.right.collapsed).toBe(false);
    expect(layout.maximized).toBeUndefined();
  });
});

describe("readLayout and writeLayout", () => {
  it("round-trips a layout through storage", () => {
    const storage = memoryStorage();
    writeLayout(STORED, storage);
    expect(readLayout(storage)).toEqual(STORED);
  });

  it("gives the default with no storage, no entry or unreadable JSON", () => {
    expect(readLayout()).toBe(DEFAULT_LAYOUT);
    expect(readLayout(memoryStorage())).toBe(DEFAULT_LAYOUT);
    expect(readLayout(memoryStorage({ [DOCK_STORAGE_KEY]: "{oops" }))).toBe(
      DEFAULT_LAYOUT,
    );
  });

  it("survives a browser that refuses storage", () => {
    expect(readLayout(refusing)).toBe(DEFAULT_LAYOUT);
    expect(() => {
      writeLayout(STORED, refusing);
    }).not.toThrow();
  });
});
