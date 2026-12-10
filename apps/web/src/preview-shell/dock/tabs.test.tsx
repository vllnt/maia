import { expect, it } from "vitest";

import { tabKeyOf } from "./drag";
import { closePane, defaultLayoutOf, openPane } from "./layout";

it("Delete removes the active tab and the final close folds the dock", () => {
  const layout = openPane(defaultLayoutOf("session"), "terminal");
  const key = tabKeyOf(
    "Delete",
    { altKey: false, shiftKey: false },
    { count: 2, index: 0 },
  );
  expect(key).toEqual({ kind: "close" });
  const survivor = closePane(layout, "terminal");
  expect(survivor.bottom.active).toBe("logs");
  expect(closePane(survivor, "logs").bottom).toEqual({
    collapsed: true,
    panes: [],
  });
  expect(closePane(layout, "session")).toBe(layout);
});
