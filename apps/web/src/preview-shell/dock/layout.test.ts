import { describe, expect, it } from "vitest";

import {
  activatePane,
  closedPanes,
  closePane,
  DEFAULT_LAYOUT,
  type DockLayout,
  dockOf,
  HOME_DOCK,
  isOpen,
  isPinned,
  movePane,
  openPane,
  otherDock,
  PANE_KINDS,
  PINNED_PANES,
  setCollapsed,
  toggleDock,
  toggleMaximized,
} from "./layout";

const OPEN_BOTTOM: DockLayout = {
  bottom: {
    active: "terminal",
    collapsed: false,
    panes: ["terminal", "logs", "checks"],
  },
  right: { active: "home", collapsed: false, panes: ["home", "files"] },
};

const SESSIONS_ONLY: DockLayout = {
  bottom: DEFAULT_LAYOUT.bottom,
  right: { active: "home", collapsed: false, panes: ["home"] },
};

describe("the default layout", () => {
  it("shows Home, Page, Automation, GitHub and Settings on the right and folds Terminal and Logs at the bottom", () => {
    expect(isOpen(DEFAULT_LAYOUT, "right")).toBe(true);
    expect(DEFAULT_LAYOUT.right.panes).toEqual([
      "home",
      "page",
      "automation",
      "github",
      "settings",
    ]);
    expect(isOpen(DEFAULT_LAYOUT, "bottom")).toBe(false);
    expect(DEFAULT_LAYOUT.right.active).toBe("home");
    expect(DEFAULT_LAYOUT.bottom.panes).toEqual(["terminal", "logs"]);
  });

  it("gives every pane a home dock and lists the rest as closed", () => {
    expect(Object.keys(HOME_DOCK).toSorted()).toEqual(PANE_KINDS.toSorted());
    expect(closedPanes(DEFAULT_LAYOUT)).toEqual([
      "usage",
      "session",
      "files",
      "changes",
      "pullRequest",
      "linkedPullRequests",
      "checks",
      "browser",
    ]);
  });

  it("names the other dock", () => {
    expect(otherDock("right")).toBe("bottom");
    expect(otherDock("bottom")).toBe("right");
  });
});

describe("openPane", () => {
  it("adds a closed pane at the end of its home dock, shows it and unfolds the dock", () => {
    const layout = openPane(DEFAULT_LAYOUT, "checks");
    expect(layout.bottom).toEqual({
      active: "checks",
      collapsed: false,
      panes: ["terminal", "logs", "checks"],
    });
    expect(openPane(DEFAULT_LAYOUT, "pullRequest").right.panes).toEqual([
      "home",
      "page",
      "automation",
      "github",
      "settings",
      "pullRequest",
    ]);
  });

  it("opens a closed pane in the dock a person names", () => {
    const layout = openPane(DEFAULT_LAYOUT, "files", "bottom");
    expect(dockOf(layout, "files")).toBe("bottom");
    expect(layout.bottom.active).toBe("files");
  });

  it("shows an open pane where it is, and moves it when a person names the other dock", () => {
    expect(openPane(DEFAULT_LAYOUT, "logs").bottom).toEqual({
      active: "logs",
      collapsed: false,
      panes: ["terminal", "logs"],
    });
    const moved = openPane(DEFAULT_LAYOUT, "logs", "right");
    expect(moved.right.panes).toEqual([
      "home",
      "page",
      "automation",
      "github",
      "settings",
      "logs",
    ]);
    expect(moved.bottom.panes).toEqual(["terminal"]);
  });
});

describe("activatePane", () => {
  it("shows a tab and unfolds its dock", () => {
    expect(activatePane(DEFAULT_LAYOUT, "logs").bottom).toEqual({
      active: "logs",
      collapsed: false,
      panes: ["terminal", "logs"],
    });
  });

  it("leaves the layout alone for a pane in no dock", () => {
    expect(activatePane(DEFAULT_LAYOUT, "browser")).toBe(DEFAULT_LAYOUT);
  });
});

describe("closePane", () => {
  it("hands the active tab to the next one, else to the one before", () => {
    expect(closePane(OPEN_BOTTOM, "terminal").bottom.active).toBe("logs");
    const onLast = activatePane(OPEN_BOTTOM, "checks");
    expect(closePane(onLast, "checks").bottom.active).toBe("logs");
  });

  it("keeps the active tab when another tab closes", () => {
    expect(closePane(OPEN_BOTTOM, "logs").bottom).toEqual({
      active: "terminal",
      collapsed: false,
      panes: ["terminal", "checks"],
    });
  });

  it("folds a dock once its last pane closes, and clears its maximize", () => {
    const one: DockLayout = {
      ...OPEN_BOTTOM,
      maximized: "right",
      right: { active: "files", collapsed: false, panes: ["files"] },
    };
    const layout = closePane(one, "files");
    expect(layout.right).toEqual({ collapsed: true, panes: [] });
    expect(layout.maximized).toBeUndefined();
    expect(isOpen(layout, "right")).toBe(false);
  });

  it("leaves the layout alone for a pane in no dock", () => {
    expect(closePane(DEFAULT_LAYOUT, "browser")).toBe(DEFAULT_LAYOUT);
  });

  it("never closes a pinned pane: Home, GitHub and Settings", () => {
    expect(PINNED_PANES.every(isPinned)).toBe(true);
    expect(isPinned("terminal")).toBe(false);
    expect(closePane(DEFAULT_LAYOUT, "home")).toBe(DEFAULT_LAYOUT);
    const moved = movePane(DEFAULT_LAYOUT, "settings", { dock: "bottom" });
    expect(closePane(moved, "settings")).toBe(moved);
  });
});

describe("movePane", () => {
  it("moves a tab to the other dock, shows it there and keeps the source's active tab", () => {
    const layout = movePane(OPEN_BOTTOM, "logs", { dock: "right" });
    expect(layout.right).toEqual({
      active: "logs",
      collapsed: false,
      panes: ["home", "files", "logs"],
    });
    expect(layout.bottom).toEqual({
      active: "terminal",
      collapsed: false,
      panes: ["terminal", "checks"],
    });
  });

  it("inserts before the tab at the index, clamped to the list", () => {
    expect(
      movePane(OPEN_BOTTOM, "logs", { dock: "right", index: 0 }).right.panes,
    ).toEqual(["logs", "home", "files"]);
    expect(
      movePane(OPEN_BOTTOM, "logs", { dock: "right", index: 99 }).right.panes,
    ).toEqual(["home", "files", "logs"]);
    expect(
      movePane(OPEN_BOTTOM, "logs", { dock: "right", index: -3 }).right.panes,
    ).toEqual(["logs", "home", "files"]);
  });

  it.each([
    [0, ["checks", "terminal", "logs"]],
    [1, ["terminal", "checks", "logs"]],
    [2, ["terminal", "logs", "checks"]],
    [3, ["terminal", "logs", "checks"]],
  ] as const)(
    "reorders within one dock: checks before index %i",
    (index, panes) => {
      expect(
        movePane(OPEN_BOTTOM, "checks", { dock: "bottom", index: index }).bottom
          .panes,
      ).toEqual(panes);
    },
  );

  it("moves the first tab right past its neighbour", () => {
    expect(
      movePane(OPEN_BOTTOM, "terminal", { dock: "bottom", index: 2 }).bottom
        .panes,
    ).toEqual(["logs", "terminal", "checks"]);
  });

  it("folds the source once it empties and unfolds the target", () => {
    const layout = movePane(SESSIONS_ONLY, "home", { dock: "bottom" });
    expect(layout.right).toEqual({ collapsed: true, panes: [] });
    expect(layout.bottom).toEqual({
      active: "home",
      collapsed: false,
      panes: ["terminal", "logs", "home"],
    });
  });

  it("opens a closed pane in the target", () => {
    expect(
      movePane(DEFAULT_LAYOUT, "browser", { dock: "bottom", index: 1 }).bottom
        .panes,
    ).toEqual(["terminal", "browser", "logs"]);
  });
});

describe("folding", () => {
  it("toggles a dock that holds panes", () => {
    const opened = toggleDock(DEFAULT_LAYOUT, "bottom");
    expect(isOpen(opened, "bottom")).toBe(true);
    expect(opened.bottom.active).toBe("terminal");
    expect(isOpen(toggleDock(opened, "bottom"), "bottom")).toBe(false);
  });

  it("unfolds an empty dock with its first pane", () => {
    const empty = movePane(SESSIONS_ONLY, "home", { dock: "bottom" });
    const right = toggleDock(empty, "right");
    expect(right.right).toEqual({
      active: "home",
      collapsed: false,
      panes: ["home"],
    });
    const bottomEmpty: DockLayout = {
      bottom: { collapsed: true, panes: [] },
      right: DEFAULT_LAYOUT.right,
    };
    expect(setCollapsed(bottomEmpty, "bottom", false).bottom).toEqual({
      active: "terminal",
      collapsed: false,
      panes: ["terminal"],
    });
  });

  it("keeps an empty dock folded when asked to fold it", () => {
    const bottomEmpty: DockLayout = {
      bottom: { collapsed: true, panes: [] },
      right: DEFAULT_LAYOUT.right,
    };
    expect(setCollapsed(bottomEmpty, "bottom", true).bottom).toEqual({
      collapsed: true,
      panes: [],
    });
  });

  it("drops a maximize when its dock folds", () => {
    const maximized = toggleMaximized(OPEN_BOTTOM, "bottom");
    expect(setCollapsed(maximized, "bottom", true).maximized).toBeUndefined();
  });
});

describe("toggleMaximized", () => {
  it("lets a dock fill its area, unfolding it first, and gives the area back", () => {
    const layout = toggleMaximized(DEFAULT_LAYOUT, "bottom");
    expect(layout.maximized).toBe("bottom");
    expect(isOpen(layout, "bottom")).toBe(true);
    expect(toggleMaximized(layout, "bottom").maximized).toBeUndefined();
  });

  it("moves the maximize from one dock to the other", () => {
    const right = toggleMaximized(
      toggleMaximized(OPEN_BOTTOM, "bottom"),
      "right",
    );
    expect(right.maximized).toBe("right");
  });
});
