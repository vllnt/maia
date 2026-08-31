import assert from "node:assert/strict";
import test from "node:test";

import {
  resizeWorkspaceSidebar,
  workspaceSidebarPolicy,
} from "./workspace-shell-model.ts";

void test("workspace sidebars resize in their visual direction", () => {
  assert.equal(
    resizeWorkspaceSidebar({ delta: 40, side: "left", width: 292 }),
    332,
  );
  assert.equal(
    resizeWorkspaceSidebar({ delta: 40, side: "right", width: 300 }),
    260,
  );
});

void test("workspace sidebar widths stay inside policy bounds", () => {
  assert.equal(
    resizeWorkspaceSidebar({ delta: -500, side: "left", width: 292 }),
    workspaceSidebarPolicy.left.minimumWidth,
  );
  assert.equal(
    resizeWorkspaceSidebar({ delta: -500, side: "right", width: 300 }),
    workspaceSidebarPolicy.right.maximumWidth,
  );
});
