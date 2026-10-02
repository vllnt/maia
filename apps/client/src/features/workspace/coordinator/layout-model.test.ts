import assert from "node:assert/strict";
import test from "node:test";

import {
  COORDINATOR_WIDE_MIN_WIDTH,
  coordinatorInspectorVisible,
  coordinatorSidebarVisible,
  createCoordinatorChromeState,
  projectCoordinatorDensity,
  reduceCoordinatorChrome,
} from "./layout-model.ts";

void test("wide panes do not become open drawers when resized", () => {
  assert.equal(projectCoordinatorDensity(COORDINATOR_WIDE_MIN_WIDTH), "wide");
  assert.deepEqual(createCoordinatorChromeState("wide"), {
    inspectorOpen: false,
    inspectorSection: "details",
    inspectorTab: "project",
    sidebarOpen: false,
    workMaximized: false,
    workOpen: false,
  });
});

void test("compact density keeps chat full-width until a drawer opens", () => {
  assert.equal(
    projectCoordinatorDensity(COORDINATOR_WIDE_MIN_WIDTH - 1),
    "compact",
  );
  const compact = createCoordinatorChromeState("compact");
  assert.equal(coordinatorSidebarVisible("compact", compact), false);
  assert.equal(coordinatorInspectorVisible("compact", compact), false);
  const opened = reduceCoordinatorChrome(compact, { type: "toggle-sidebar" });
  assert.equal(coordinatorSidebarVisible("compact", opened), true);
  const inspector = reduceCoordinatorChrome(opened, {
    type: "toggle-inspector",
  });
  assert.equal(coordinatorSidebarVisible("compact", inspector), false);
  assert.equal(coordinatorInspectorVisible("compact", inspector), true);
});

void test("resize preserves at most one drawer across every chrome action", () => {
  const state = createCoordinatorChromeState("wide");
  assert.equal(coordinatorSidebarVisible("wide", state), true);
  assert.equal(coordinatorInspectorVisible("wide", state), false);
  assert.equal(
    coordinatorInspectorVisible(
      "wide",
      reduceCoordinatorChrome(state, { type: "toggle-inspector" }),
    ),
    true,
  );
  const closed = (
    [
      { type: "toggle-sidebar" },
      { type: "toggle-inspector" },
      { tab: "workspace", type: "set-inspector-tab" },
      { type: "close-drawers" },
    ] as const
  ).reduce((previous, action) => {
    const state = reduceCoordinatorChrome(previous, action);
    assert.equal(
      coordinatorSidebarVisible("compact", state) &&
        coordinatorInspectorVisible("compact", state),
      false,
    );
    return state;
  }, state);
  assert.equal(closed.sidebarOpen || closed.inspectorOpen, false);
});

void test("three panes retain at least 600px for conversation", () => {
  assert.ok(COORDINATOR_WIDE_MIN_WIDTH - 292 - 300 >= 600);
});

void test("inspector section survives close and reopen", () => {
  const selected = reduceCoordinatorChrome(
    createCoordinatorChromeState("compact"),
    { section: "automations", type: "set-inspector-section" },
  );
  const closed = reduceCoordinatorChrome(selected, { type: "close-drawers" });
  assert.equal(
    reduceCoordinatorChrome(closed, { type: "toggle-inspector" })
      .inspectorSection,
    "automations",
  );
});

void test("inspector tab selection opens the inspector", () => {
  const next = reduceCoordinatorChrome(
    createCoordinatorChromeState("compact"),
    {
      tab: "workspace",
      type: "set-inspector-tab",
    },
  );
  assert.equal(next.inspectorOpen, true);
  assert.equal(next.inspectorTab, "workspace");
});

void test("the work panel opens as one sheet on compact layouts and maximizes on wide ones", () => {
  const compact = createCoordinatorChromeState("compact");
  const opened = reduceCoordinatorChrome(
    reduceCoordinatorChrome(compact, { type: "toggle-sidebar" }),
    { type: "toggle-work" },
  );
  assert.deepEqual([opened.workOpen, opened.sidebarOpen], [true, false]);
  assert.equal(
    reduceCoordinatorChrome(opened, { type: "close-drawers" }).workOpen,
    false,
  );
  const maximized = reduceCoordinatorChrome(compact, {
    type: "toggle-work-maximized",
  });
  assert.equal(maximized.workMaximized, true);
});
