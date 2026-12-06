import { describe, expect, it } from "vitest";

import { newGoalPathOf } from "./top-row";
import { type Overlay, togglesOf, workspaceIdOf } from "./use-frame";

import { DEFAULT_WORKSPACE_ID } from "..";

type Call = readonly [string, ...unknown[]];

/** A dock, a row and an overlay that record what the toggles ask of them. */
const parts = ({
  allowPanel = true,
  bottomOpen = false,
  mode,
  overlay,
  rightOpen,
}: {
  readonly allowPanel?: boolean;
  readonly bottomOpen?: boolean;
  readonly mode: "desktop" | "mobile" | "tablet";
  readonly overlay?: Overlay;
  readonly rightOpen: boolean;
}) => {
  const calls: Call[] = [];
  const toggles = togglesOf({
    allowPanel,
    dock: {
      isOpen: (dock) =>
        (dock === "right" && rightOpen) || (dock === "bottom" && bottomOpen),
      setCollapsed: (dock, collapsed) => {
        calls.push(["setCollapsed", dock, collapsed]);
      },
      toggle: (dock) => {
        calls.push(["toggle", dock]);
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

  it("opens the Workspace goals with the new-goal line", () => {
    expect(newGoalPathOf("studio")).toBe("/preview/w/studio/goals?new=1");
  });
});
