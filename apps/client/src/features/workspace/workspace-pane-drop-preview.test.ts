import assert from "node:assert/strict";
import test from "node:test";

import { resolvePaneDropPlacement } from "./workspace-pane-drop-preview.ts";

const pane = { height: 600, width: 1000 } as const;

void test("pane drop geometry keeps the tab strip and center as tab moves", () => {
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 20, y: 20 }), "center");
  assert.equal(
    resolvePaneDropPlacement({ ...pane, x: pane.width / 2, y: 300 }),
    "center",
  );
});

void test("pane drop geometry selects the nearest bounded split edge", () => {
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 10, y: 300 }), "left");
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 990, y: 300 }), "right");
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 500, y: 50 }), "up");
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 500, y: 590 }), "down");
  assert.equal(resolvePaneDropPlacement({ ...pane, x: 10, y: 50 }), "left");
});

void test("hostile or incomplete pane geometry fails to a non-splitting move", () => {
  assert.equal(
    resolvePaneDropPlacement({ height: 0, width: 1000, x: 10, y: 10 }),
    "center",
  );
  assert.equal(
    resolvePaneDropPlacement({ ...pane, x: Number.NaN, y: 200 }),
    "center",
  );
  assert.equal(resolvePaneDropPlacement({ ...pane, x: -1, y: 200 }), "center");
});
