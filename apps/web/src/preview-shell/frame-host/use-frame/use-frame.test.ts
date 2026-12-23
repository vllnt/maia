import { describe, expect, it } from "vitest";

import { defaultLayoutOf, type DockLayout } from "../../dock";

const DEFAULT_LAYOUT = defaultLayoutOf("project");

import { DEFAULT_WORKSPACE_ID } from "../..";

import { type Overlay, togglesOf } from "./overlay";
import { newGoalPathOf } from "./top-row";
import {
  hasNativeMenuAccelerators,
  layerAllowsAction,
  workspaceIdOf,
} from "./use-frame";

type Call = readonly [string, ...unknown[]];

/** A dock, a row and an overlay that record what the toggles ask of them. */
const parts = ({
  allowPanel = true,
  bottomOpen = false,
  layout = DEFAULT_LAYOUT,
  mode,
  overlay,
  rightOpen,
}: {
  readonly allowPanel?: boolean;
  readonly bottomOpen?: boolean;
  readonly layout?: DockLayout;
  readonly mode: "desktop" | "mobile" | "tablet";
  readonly overlay?: Overlay;
  readonly rightOpen: boolean;
}) => {
  const calls: Call[] = [];
  const toggles = togglesOf({
    allowPanel,
    dock: {
      focusTerminal: () => {
        calls.push(["focusTerminal"]);
      },
      isOpen: (dock) =>
        (dock === "right" && rightOpen) || (dock === "bottom" && bottomOpen),
      layout,
      open: (pane) => {
        calls.push(["open", pane]);
      },
      setCollapsed: (dock, collapsed) => {
        calls.push(["setCollapsed", dock, collapsed]);
      },
      toggle: (dock) => {
        calls.push(["toggle", dock]);
      },
      toggleMaximized: (dock) => {
        calls.push(["toggleMaximized", dock]);
      },
    },
    mode,
    overlay: {
      overlay,
      setOverlay: (next) => {
        calls.push(["setOverlay", next]);
      },
    },
    row: {
      collapsed: () => false,
      toggle: (id) => {
        calls.push(["row.toggle", id]);
      },
    },
  });
  return { calls, toggles };
};

it("delegates terminal focus to the dock's focus owner", () => {
  const { calls, toggles } = parts({ mode: "desktop", rightOpen: false });
  toggles.focusTerminal();
  expect(calls).toEqual([["focusTerminal"]]);
});

describe("togglesOf", () => {
  it("folds the right dock in place on desktop", () => {
    const { calls, toggles } = parts({ mode: "desktop", rightOpen: true });
    expect(toggles.panelOpen).toBe(true);
    toggles.togglePanel();
    toggles.toggleBottom();
    toggles.toggleRail();
    expect(calls).toEqual([
      ["toggle", "right"],
      ["toggle", "bottom"],
      ["row.toggle", "rail"],
    ]);
  });

  it("opens the right dock's drawer below desktop width, unfolding the dock", () => {
    const { calls, toggles } = parts({ mode: "tablet", rightOpen: false });
    expect(toggles.panelOpen).toBe(false);
    toggles.togglePanel();
    expect(calls).toEqual([
      ["setOverlay", "panel-drawer"],
      ["setCollapsed", "right", false],
    ]);
  });

  it("closes the drawer without folding the dock", () => {
    const { calls, toggles } = parts({
      mode: "mobile",
      overlay: "panel-drawer",
      rightOpen: true,
    });
    expect(toggles.panelOpen).toBe(true);
    toggles.togglePanel();
    expect(calls).toEqual([["setOverlay", undefined]]);
  });

  it("reports whether the bottom dock is open, for the sidebar button and the command runner", () => {
    const shown = parts({
      bottomOpen: true,
      mode: "desktop",
      rightOpen: false,
    });
    const hidden = parts({ mode: "desktop", rightOpen: false });
    expect(shown.toggles.bottomOpen).toBe(true);
    expect(hidden.toggles.bottomOpen).toBe(false);
  });

  it("keeps the panel shut on a page without one", () => {
    const { calls, toggles } = parts({
      allowPanel: false,
      mode: "desktop",
      rightOpen: true,
    });
    expect(toggles.panelOpen).toBe(false);
    toggles.togglePanel();
    expect(calls).toEqual([]);
  });

  it("opens the Session tab in the right dock, as the drawer below desktop width", () => {
    const desktop = parts({ mode: "desktop", rightOpen: true });
    desktop.toggles.toggleSession();
    expect(desktop.calls).toEqual([["open", "session"]]);
    const phone = parts({ mode: "mobile", rightOpen: false });
    phone.toggles.toggleSession();
    expect(phone.calls).toEqual([
      ["open", "session"],
      ["setOverlay", "panel-drawer"],
    ]);
  });

  it("folds the pinned Session tab's dock while the tab shows, and opens it where it sits", () => {
    const shownRight = parts({
      layout: defaultLayoutOf("session"),
      mode: "desktop",
      rightOpen: true,
    });
    shownRight.toggles.toggleSession();
    expect(shownRight.calls).toEqual([["toggle", "right"]]);
    const inDrawer = parts({
      layout: defaultLayoutOf("session"),
      mode: "mobile",
      overlay: "panel-drawer",
      rightOpen: true,
    });
    inDrawer.toggles.toggleSession();
    expect(inDrawer.calls).toEqual([["setOverlay", undefined]]);
    const below: DockLayout = {
      ...DEFAULT_LAYOUT,
      bottom: { active: "session", collapsed: true, panes: ["session"] },
    };
    const folded = parts({ layout: below, mode: "desktop", rightOpen: true });
    folded.toggles.toggleSession();
    expect(folded.calls).toEqual([["open", "session"]]);
    const shownBelow = parts({
      bottomOpen: true,
      layout: below,
      mode: "mobile",
      rightOpen: false,
    });
    shownBelow.toggles.toggleSession();
    expect(shownBelow.calls).toEqual([["setCollapsed", "bottom", true]]);
  });

  it("reopens a phone Session sheet on its remembered Files tab", () => {
    const phone = parts({
      layout: {
        ...DEFAULT_LAYOUT,
        right: {
          active: "files",
          collapsed: true,
          panes: ["session", "files"],
        },
      },
      mode: "mobile",
      rightOpen: false,
    });
    phone.toggles.toggleSession();
    expect(phone.calls).toEqual([
      ["setOverlay", "panel-drawer"],
      ["setCollapsed", "right", false],
    ]);
  });

  it("keeps the Session tab shut on a page without the right panel", () => {
    const { calls, toggles } = parts({
      allowPanel: false,
      mode: "desktop",
      rightOpen: true,
    });
    toggles.toggleSession();
    expect(calls).toEqual([]);
  });

  it("opens a tool's pane where it sits, as the drawer below desktop width", () => {
    const desktop = parts({ mode: "desktop", rightOpen: false });
    desktop.toggles.openTool("browser");
    desktop.toggles.openTool("terminal");
    expect(desktop.calls).toEqual([
      ["open", "browser"],
      ["open", "terminal"],
    ]);
    const tablet = parts({ mode: "tablet", rightOpen: false });
    tablet.toggles.openTool("linkedPullRequests");
    expect(tablet.calls).toEqual([
      ["open", "linkedPullRequests"],
      ["setOverlay", "panel-drawer"],
    ]);
    // A bottom pane shuts the drawer that would cover it.
    const phone = parts({
      mode: "mobile",
      overlay: "panel-drawer",
      rightOpen: true,
    });
    phone.toggles.openTool("terminal");
    expect(phone.calls).toEqual([
      ["open", "terminal"],
      ["setOverlay", undefined],
    ]);
  });

  it("opens no drawer over a maximized right dock, which already fills the centre", () => {
    const { calls, toggles } = parts({
      layout: { ...DEFAULT_LAYOUT, maximized: "right" },
      mode: "tablet",
      rightOpen: true,
    });
    toggles.openTool("browser");
    expect(calls).toEqual([["open", "browser"]]);
  });

  it("opens a tool where a person moved it, and no right pane on a page without the panel", () => {
    const moved = parts({
      allowPanel: false,
      layout: {
        ...DEFAULT_LAYOUT,
        bottom: { active: "files", collapsed: false, panes: ["files"] },
      },
      mode: "desktop",
      rightOpen: false,
    });
    moved.toggles.openTool("files");
    moved.toggles.openTool("browser");
    expect(moved.calls).toEqual([["open", "files"]]);
  });

  it("maximizes the right dock beside the page, never on a phone or a page without it", () => {
    const desktop = parts({ mode: "desktop", rightOpen: true });
    desktop.toggles.toggleMaximize();
    expect(desktop.calls).toEqual([["toggleMaximized", "right"]]);
    const phone = parts({ mode: "mobile", rightOpen: true });
    phone.toggles.toggleMaximize();
    const none = parts({ allowPanel: false, mode: "desktop", rightOpen: true });
    none.toggles.toggleMaximize();
    expect([...phone.calls, ...none.calls]).toEqual([]);
  });

  it("opens the rail as a drawer on phones", () => {
    const { calls, toggles } = parts({ mode: "mobile", rightOpen: true });
    expect(toggles.railOpen).toBe(false);
    toggles.toggleRail();
    expect(calls).toEqual([["setOverlay", "rail-drawer"]]);
  });
});

describe("workspaceIdOf and newGoalPathOf", () => {
  it("reads the route's Workspace, the default one outside a Workspace", () => {
    expect(workspaceIdOf({ kind: "goals", workspaceId: "studio" })).toBe(
      "studio",
    );
    expect(workspaceIdOf({ kind: "settings" })).toBe(DEFAULT_WORKSPACE_ID);
  });

  it("names the Workspace the shown data belongs to outside a Workspace", () => {
    const data = { workspaceId: "container_one" };
    expect(workspaceIdOf({ kind: "settings" }, data)).toBe("container_one");
    expect(workspaceIdOf({ kind: "goals", workspaceId: "studio" }, data)).toBe(
      "studio",
    );
  });

  it("opens the Workspace Tasks page with the new-task line", () => {
    expect(newGoalPathOf("studio")).toBe("/preview/w/studio/tasks?new=1");
  });
});

describe("hasNativeMenuAccelerators", () => {
  it("defers Mod+K and Mod+, only when macOS Desktop binds a native menu bar", () => {
    expect(hasNativeMenuAccelerators(true, true)).toBe(true);
    expect(hasNativeMenuAccelerators(true, false)).toBe(false);
    expect(hasNativeMenuAccelerators(false, true)).toBe(false);
    expect(hasNativeMenuAccelerators(false, false)).toBe(false);
  });
});

describe("layerAllowsAction", () => {
  it("lets the Panel sheet toggle itself and Session while blocking unrelated chords", () => {
    const panel = { id: "preview-panel", isLauncher: false };
    expect(layerAllowsAction(panel, "toggle-session")).toBe(true);
    expect(layerAllowsAction(panel, "toggle-panel")).toBe(true);
    expect(layerAllowsAction(panel, "launcher")).toBe(false);
    expect(layerAllowsAction(panel, "go-projects")).toBe(false);
    expect(layerAllowsAction(panel, "toggle-rail")).toBe(false);
  });

  it("lets the mobile sidebar and bottom dock toggle themselves alone", () => {
    const rail = { id: "preview-rail", isLauncher: false };
    expect(layerAllowsAction(rail, "toggle-rail")).toBe(true);
    expect(layerAllowsAction(rail, "toggle-session")).toBe(false);
    const bottom = { id: "preview-bottom", isLauncher: false };
    expect(layerAllowsAction(bottom, "toggle-bottom")).toBe(true);
    expect(layerAllowsAction(bottom, "focus-terminal")).toBe(true);
    expect(layerAllowsAction(bottom, "toggle-panel")).toBe(false);
  });

  it("lets the launcher toggle itself and keeps modal dialogs and menus closed to frame chords", () => {
    const launcher = { id: "", isLauncher: true };
    expect(layerAllowsAction(launcher, "launcher")).toBe(true);
    expect(layerAllowsAction(launcher, "toggle-session")).toBe(false);
    const modal = { id: "", isLauncher: false };
    expect(layerAllowsAction(modal, "launcher")).toBe(false);
    expect(layerAllowsAction(modal, "toggle-session")).toBe(false);
    expect(layerAllowsAction(modal, "toggle-panel")).toBe(false);
    expect(layerAllowsAction(modal, "go-inbox")).toBe(false);
  });
});
