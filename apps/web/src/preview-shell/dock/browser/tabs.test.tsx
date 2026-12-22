import { expect, it } from "vitest";

import { closePane, defaultLayoutOf, openPane } from "../layout";

import { tabKeyOf } from "./drag";

it("Delete and Backspace remove the active tab and the final close folds the dock", () => {
  const layout = openPane(defaultLayoutOf("session"), "terminal");
  ["Delete", "Backspace"].forEach((pressed) => {
    expect(
      tabKeyOf(
        pressed,
        { altKey: false, shiftKey: false },
        { count: 2, index: 0 },
      ),
    ).toEqual({ kind: "close" });
  });
  const survivor = closePane(layout, "terminal");
  expect(survivor.bottom.active).toBe("logs");
  expect(closePane(survivor, "logs").bottom).toEqual({
    collapsed: true,
    panes: [],
  });
  expect(closePane(layout, "session")).toBe(layout);
});
