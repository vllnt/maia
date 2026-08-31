import assert from "node:assert/strict";
import test from "node:test";

import {
  createWorkbenchState,
  getWorkbenchLayoutSnapshot,
  getWorkbenchTabNavigationTarget,
  maxWorkspaceTabs,
  minimumPaneWeight,
  reduceWorkbenchState,
  type WorkbenchTab,
} from "./workspace-pane-model.ts";

void test("tab keyboard navigation is bounded, ordered, and wraps", () => {
  const tabs = ["terminal-1", "agent", "diff"];
  assert.equal(getWorkbenchTabNavigationTarget(tabs, "agent", "next"), "diff");
  assert.equal(
    getWorkbenchTabNavigationTarget(tabs, "terminal-1", "previous"),
    "diff",
  );
  assert.equal(
    getWorkbenchTabNavigationTarget(tabs, "diff", "next"),
    "terminal-1",
  );
  assert.equal(
    getWorkbenchTabNavigationTarget(tabs, "agent", "first"),
    "terminal-1",
  );
  assert.equal(getWorkbenchTabNavigationTarget(tabs, "agent", "last"), "diff");
  assert.equal(getWorkbenchTabNavigationTarget([], "agent", "next"), undefined);
});

void test("pane keyboard navigation wraps through bounded pane order", () => {
  let state = createWorkbenchState();
  state = reduceWorkbenchState(state, {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  assert.equal(state.activePaneId, "pane-2");
  state = reduceWorkbenchState(state, {
    direction: "next",
    type: "navigate-workbench-pane",
  });
  assert.equal(state.activePaneId, "pane-1");
  state = reduceWorkbenchState(state, {
    direction: "previous",
    type: "navigate-workbench-pane",
  });
  assert.equal(state.activePaneId, "pane-2");
});

void test("directional terminal creation and tab drops produce a recursive pane tree", () => {
  const horizontal = reduceWorkbenchState(createWorkbenchState(), {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  const withThirdTerminal = reduceWorkbenchState(horizontal, {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });
  const nested = reduceWorkbenchState(withThirdTerminal, {
    placement: "down",
    sourcePaneId: "pane-1",
    tabId: "terminal-3",
    targetPaneId: "pane-1",
    type: "drop-workbench-tab",
  });
  const snapshot = getWorkbenchLayoutSnapshot(nested);

  assert.equal(snapshot.version, 2);
  assert.equal(snapshot.tabLimit, maxWorkspaceTabs);
  assert.equal(snapshot.root.kind, "split");
  assert.equal(snapshot.root.axis, "horizontal");
  assert.equal(snapshot.root.children[0].kind, "split");
  if (snapshot.root.children[0].kind !== "split") return;
  assert.equal(snapshot.root.children[0].axis, "vertical");
  assert.deepEqual(
    snapshot.root.children[0].children.map((child) =>
      child.kind === "pane" ? child.paneId : child.splitId,
    ),
    ["pane-1", "pane-3"],
  );
  assert.equal(JSON.stringify(snapshot).includes("maximizedPaneId"), false);
});

void test("terminal tabs have unique monotonic identities and a hard cap", () => {
  const state = Array.from({ length: maxWorkspaceTabs + 4 }).reduce<
    ReturnType<typeof createWorkbenchState>
  >(
    (current) =>
      reduceWorkbenchState(current, {
        paneId: "pane-1",
        type: "create-terminal-tab",
      }),
    createWorkbenchState(),
  );
  const terminalTabs = state.workbenchTabs.filter(
    (tab) => tab.kind === "terminal",
  );

  assert.equal(state.workbenchTabs.length, maxWorkspaceTabs);
  assert.equal(
    new Set(state.workbenchTabs.map((tab) => tab.id)).size,
    maxWorkspaceTabs,
  );
  assert.equal(terminalTabs.at(-1)?.title, "Terminal 16");
});

void test("closing tabs selects a neighbor, collapses empty panes, and permits one empty root", () => {
  const withTerminal = reduceWorkbenchState(createWorkbenchState(), {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });
  const selected = reduceWorkbenchState(withTerminal, {
    paneId: "pane-1",
    tabId: "terminal-1",
    type: "set-workbench-tab",
  });
  const withoutFirstTerminal = reduceWorkbenchState(selected, {
    paneId: "pane-1",
    tabId: "terminal-1",
    type: "close-workbench-tab",
  });
  assert.equal(
    withoutFirstTerminal.workbenchPanes[0]?.activeTabId,
    "terminal-2",
  );

  const split = reduceWorkbenchState(withoutFirstTerminal, {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  const collapsed = reduceWorkbenchState(split, {
    paneId: "pane-2",
    tabId: "terminal-3",
    type: "close-workbench-tab",
  });
  assert.equal(collapsed.workbenchPanes.length, 1);
  assert.equal(collapsed.workbenchLayout.kind, "pane");

  const emptied = collapsed.workbenchPanes[0]?.tabIds.reduce(
    (current, tabId) =>
      reduceWorkbenchState(current, {
        paneId: "pane-1",
        tabId,
        type: "close-workbench-tab",
      }),
    collapsed,
  );
  assert.ok(emptied !== undefined);
  assert.deepEqual(emptied.workbenchPanes[0]?.tabIds, []);
  assert.equal(emptied.workbenchPanes[0]?.activeTabId, undefined);
});

void test("dropping a tab on another tab reorders without changing its identity", () => {
  const withSecondTerminal = reduceWorkbenchState(createWorkbenchState(), {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });
  const reordered = reduceWorkbenchState(withSecondTerminal, {
    placement: "center",
    sourcePaneId: "pane-1",
    tabId: "terminal-2",
    targetPaneId: "pane-1",
    targetTabId: "terminal-1",
    type: "drop-workbench-tab",
  });

  assert.deepEqual(reordered.workbenchPanes[0]?.tabIds, [
    "terminal-2",
    "terminal-1",
  ]);
  assert.equal(reordered.workbenchPanes[0]?.activeTabId, "terminal-2");
});

void test("node terminal projection stays distinct from tab identity across moves", () => {
  const bound = reduceWorkbenchState(createWorkbenchState(), {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-01",
      terminalRevision: "10",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const split = reduceWorkbenchState(bound, {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  const moved = reduceWorkbenchState(split, {
    placement: "center",
    sourcePaneId: "pane-1",
    tabId: "terminal-1",
    targetPaneId: "pane-2",
    type: "drop-workbench-tab",
  });
  const terminal = moved.workbenchTabs.find(
    (tab): tab is Extract<WorkbenchTab, { kind: "terminal" }> =>
      tab.id === "terminal-1" && tab.kind === "terminal",
  );

  assert.equal(terminal?.id, "terminal-1");
  assert.equal(terminal?.binding.state, "projected");
  if (terminal?.binding.state === "projected") {
    assert.equal(terminal.binding.terminalId, "node-terminal-01");
    assert.equal(terminal.binding.terminalGeneration, 4);
  }
  assert.equal(
    moved.workbenchPanes
      .find((pane) => pane.id === "pane-2")
      ?.tabIds.includes("terminal-1"),
    true,
  );
});

void test("terminal binding rejects duplicate node identity and hostile generation", () => {
  const initial = createWorkbenchState();
  const first = reduceWorkbenchState(initial, {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-01",
      terminalRevision: "10",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const secondTab = reduceWorkbenchState(first, {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });
  const duplicate = reduceWorkbenchState(secondTab, {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-01",
      terminalRevision: "10",
    },
    tabId: "terminal-2",
    type: "bind-terminal-tab",
  });
  const hostile = reduceWorkbenchState(first, {
    binding: {
      state: "projected",
      terminalGeneration: 0,
      terminalId: "node-terminal-02",
      terminalRevision: "1",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const oversized = reduceWorkbenchState(first, {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "t".repeat(129),
      terminalRevision: "1",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const malformedRevision = reduceWorkbenchState(first, {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-02",
      terminalRevision: "01",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });

  assert.equal(duplicate, secondTab);
  assert.equal(hostile, first);
  assert.equal(oversized, first);
  assert.equal(malformedRevision, first);
});

void test("terminal create and mutation recovery fences survive tab replacement and remount state", () => {
  const fencedCreate = reduceWorkbenchState(createWorkbenchState(), {
    type: "fence-terminal-create",
    workspaceId: "workspace-1",
  });
  const withReplacement = reduceWorkbenchState(fencedCreate, {
    paneId: "pane-1",
    type: "create-terminal-tab",
  });
  assert.deepEqual(withReplacement.terminalCreateFences, ["workspace-1"]);

  const bound = reduceWorkbenchState(withReplacement, {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-01",
      terminalRevision: "10",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const unknown = reduceWorkbenchState(bound, {
    reason: "mutation-outcome-unknown",
    tabId: "terminal-1",
    type: "require-terminal-recovery",
  });
  const terminal = unknown.workbenchTabs.find(
    (tab) => tab.id === "terminal-1" && tab.kind === "terminal",
  );
  assert.equal(
    terminal?.kind === "terminal" && terminal.binding.state === "projected"
      ? terminal.binding.recovery
      : undefined,
    "mutation-outcome-unknown",
  );
  assert.equal(
    reduceWorkbenchState(unknown, {
      tabId: "terminal-1",
      type: "clear-terminal-output-recovery",
    }),
    unknown,
  );
});

void test("only renderer saturation recovery can be explicitly cleared for durable reread", () => {
  const bound = reduceWorkbenchState(createWorkbenchState(), {
    binding: {
      state: "projected",
      terminalGeneration: 4,
      terminalId: "node-terminal-01",
      terminalRevision: "10",
    },
    tabId: "terminal-1",
    type: "bind-terminal-tab",
  });
  const required = reduceWorkbenchState(bound, {
    reason: "output-resync-required",
    tabId: "terminal-1",
    type: "require-terminal-recovery",
  });
  const cleared = reduceWorkbenchState(required, {
    tabId: "terminal-1",
    type: "clear-terminal-output-recovery",
  });
  const terminal = cleared.workbenchTabs.find(
    (tab) => tab.id === "terminal-1" && tab.kind === "terminal",
  );
  assert.equal(
    terminal?.kind === "terminal" && terminal.binding.state === "projected"
      ? terminal.binding.recovery
      : undefined,
    undefined,
  );
});

void test("resize clamps weights and maximize preserves the layout snapshot", () => {
  const split = reduceWorkbenchState(createWorkbenchState(), {
    direction: "right",
    paneId: "pane-1",
    type: "create-terminal-split",
  });
  const resized = reduceWorkbenchState(split, {
    delta: 10,
    splitId: "split-1",
    type: "resize-workbench-split",
  });
  const maximized = reduceWorkbenchState(resized, {
    paneId: "pane-2",
    type: "toggle-maximized-pane",
  });
  const snapshot = getWorkbenchLayoutSnapshot(maximized);

  assert.equal(snapshot.root.kind, "split");
  if (snapshot.root.kind !== "split") return;
  assert.deepEqual(snapshot.root.weights, [
    2 - minimumPaneWeight,
    minimumPaneWeight,
  ]);
  assert.equal(snapshot.maximizedPaneId, "pane-2");
  assert.equal(snapshot.activePaneId, "pane-2");
});
