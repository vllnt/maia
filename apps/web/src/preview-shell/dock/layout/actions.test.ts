import { describe, expect, it } from "vitest";

import { type PaneActionId, paneActionsOf } from "./actions";
import { defaultLayoutOf, type DockLayout } from "./layout";

const DEFAULT_LAYOUT = defaultLayoutOf("project");

const LAYOUT: DockLayout = {
  bottom: {
    active: "terminal",
    collapsed: false,
    panes: ["terminal", "logs", "checks"],
  },
  right: { active: "home", collapsed: false, panes: ["home"] },
};

const action = (
  layout: DockLayout,
  pane: "checks" | "home" | "logs" | "terminal",
  id: PaneActionId,
) => {
  const found = paneActionsOf(layout, pane).find((each) => each.id === id);
  if (found === undefined) throw new Error(`no ${id} for ${pane}`);
  return found;
};

describe("paneActionsOf", () => {
  it("lists move, reorder, maximize and close in that order", () => {
    expect(paneActionsOf(LAYOUT, "logs").map(({ label }) => label)).toEqual([
      "Move to right",
      "Move left",
      "Move right",
      "Maximize panel",
      "Close",
    ]);
    expect(action(LAYOUT, "home", "move-dock").label).toBe("Move to bottom");
  });

  it("offers nothing for a pane in no dock", () => {
    expect(paneActionsOf(DEFAULT_LAYOUT, "browser")).toEqual([]);
  });

  it("moves a pane to the other dock", () => {
    const layout = action(LAYOUT, "logs", "move-dock").apply(LAYOUT);
    expect(layout.right.panes).toEqual(["home", "logs"]);
    expect(layout.bottom.panes).toEqual(["terminal", "checks"]);
  });

  it("moves a tab one place either way, and disables the move past an end", () => {
    expect(
      action(LAYOUT, "logs", "move-left").apply(LAYOUT).bottom.panes,
    ).toEqual(["logs", "terminal", "checks"]);
    expect(
      action(LAYOUT, "logs", "move-right").apply(LAYOUT).bottom.panes,
    ).toEqual(["terminal", "checks", "logs"]);
    expect(action(LAYOUT, "terminal", "move-left").disabled).toBe(true);
    expect(action(LAYOUT, "checks", "move-right").disabled).toBe(true);
    expect(action(LAYOUT, "home", "move-right").disabled).toBe(true);
  });

  it("maximizes the pane's dock, then offers to restore it", () => {
    const maximized = action(LAYOUT, "logs", "maximize").apply(LAYOUT);
    expect(maximized.maximized).toBe("bottom");
    expect(action(maximized, "logs", "maximize").label).toBe(
      "Restore panel size",
    );
    expect(
      action(maximized, "logs", "maximize").apply(maximized).maximized,
    ).toBeUndefined();
  });

  it("offers no close for a pinned pane", () => {
    expect(paneActionsOf(LAYOUT, "home").map(({ id }) => id)).toEqual([
      "move-dock",
      "move-left",
      "move-right",
      "maximize",
    ]);
  });

  it("closes the pane", () => {
    expect(action(LAYOUT, "logs", "close").apply(LAYOUT).bottom.panes).toEqual([
      "terminal",
      "checks",
    ]);
  });
});
