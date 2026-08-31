import assert from "node:assert/strict";
import test from "node:test";

import { prototypeFixture } from "./workspace-fixture.ts";
import {
  activityLimit,
  createWorkspaceState,
  maxWorkspacePanes,
  steerDraftLimit,
  workspaceReducer,
} from "./workspace-model.ts";

void test("project navigation selects the first session or the empty state", () => {
  const initial = createWorkspaceState();
  const next = workspaceReducer(initial, {
    projectId: "project-notes",
    type: "select-project",
  });

  assert.equal(next.selectedProjectId, "project-notes");
  assert.equal(next.selectedSessionId, undefined);
  assert.equal(next.fixtureView, "empty");
});

void test("approval, interrupt, and resume actions have explicit states", () => {
  const initial = createWorkspaceState();
  const approved = workspaceReducer(initial, { type: "approve" });
  const interrupted = workspaceReducer(approved, { type: "interrupt" });
  const resumed = workspaceReducer(interrupted, { type: "resume" });

  assert.equal(approved.approvalState, "approved");
  assert.equal(interrupted.runState, "interrupted");
  assert.equal(resumed.runState, "streaming");
});

void test("a real-terminal-shaped unavailable record is the default surface", () => {
  const initial = createWorkspaceState();
  const nextTerminal = workspaceReducer(initial, {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });

  assert.equal(initial.workbenchPanes[0]?.activeTabId, "terminal-1");
  assert.equal(nextTerminal.workbenchPanes[0]?.activeTabId, "terminal-2");
  assert.deepEqual(nextTerminal.workbenchTabs.at(-1), {
    binding: {
      reason: "browser-safe-live-terminal-sdk-unavailable",
      state: "unavailable",
    },
    id: "terminal-2",
    kind: "terminal",
    ordinal: 2,
    title: "Terminal 2",
  });
});

void test("dragging a tab can split and rejoin bounded workspace panes", () => {
  const initial = createWorkspaceState();
  const split = workspaceReducer(initial, {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });

  assert.equal(split.workbenchPanes.length, 2);
  assert.deepEqual(split.workbenchPanes[0]?.tabIds, ["terminal-1"]);
  assert.deepEqual(split.workbenchPanes[1]?.tabIds, ["terminal-2"]);
  assert.equal(split.activePaneId, "pane-2");

  const joined = workspaceReducer(split, {
    placement: "center",
    sourcePaneId: "pane-2",
    tabId: "terminal-2",
    targetPaneId: "pane-1",
    type: "drop-workbench-tab",
  });

  assert.equal(joined.workbenchPanes.length, 1);
  assert.equal(joined.workbenchPanes[0]?.activeTabId, "terminal-2");
  assert.equal(joined.workbenchPanes[0]?.tabIds.length, 2);
});

void test("pane creation stops at the explicit workspace limit", () => {
  const first = workspaceReducer(createWorkspaceState(), {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  const second = workspaceReducer(first, {
    direction: "right",
    paneId: "pane-2",
    type: "create-terminal-split",
  });
  const third = workspaceReducer(second, {
    direction: "right",
    paneId: "pane-3",
    type: "create-terminal-split",
  });
  const blocked = workspaceReducer(third, {
    direction: "right",
    paneId: "pane-4",
    type: "create-terminal-split",
  });

  assert.equal(third.workbenchPanes.length, maxWorkspacePanes);
  assert.deepEqual(blocked.workbenchPanes, third.workbenchPanes);
});

void test("steering requires direct input and records it in the activity stream", () => {
  const initial = createWorkspaceState();
  const unchanged = workspaceReducer(initial, { type: "steer" });
  const withDraft = workspaceReducer(unchanged, {
    type: "set-steer-draft",
    value: "Verify keyboard focus order.",
  });
  const steered = workspaceReducer(withDraft, { type: "steer" });

  assert.match(unchanged.lastNotice, /Write a direction/);
  assert.equal(steered.steerDraft, "");
  assert.equal(steered.activity.at(-1)?.detail, "Verify keyboard focus order.");
});

void test("steering input is bounded before it enters fixture state", () => {
  const initial = createWorkspaceState();
  const next = workspaceReducer(initial, {
    type: "set-steer-draft",
    value: "x".repeat(steerDraftLimit + 100),
  });

  assert.equal(next.steerDraft.length, steerDraftLimit);
});

void test("streamed activity is bounded to the documented client page limit", () => {
  const state = Array.from({ length: activityLimit + 25 }).reduce<
    ReturnType<typeof createWorkspaceState>
  >((current, _, index) => {
    return workspaceReducer(current, {
      item: {
        detail: `Synthetic event ${String(index)}`,
        id: `event-${String(index)}`,
        kind: "system",
        label: "Bounded event",
        time: "Now",
      },
      type: "append-activity",
    });
  }, createWorkspaceState());

  assert.equal(state.activity.length, activityLimit);
  assert.equal(state.activity.at(-1)?.id, "event-124");
});

void test("prototype data cannot be mistaken for product authority", () => {
  assert.equal(prototypeFixture.source, "synthetic-fixture");
  assert.equal(prototypeFixture.authority, "none");
  assert.equal(prototypeFixture.node.mode, "simulated-local-node");
});
