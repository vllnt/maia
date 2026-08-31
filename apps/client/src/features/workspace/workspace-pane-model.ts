import {
  isTerminalGenerationAllowed,
  isTerminalIdentifierAllowed,
  isTerminalRevisionAllowed,
} from "../terminal/terminal-identity-policy.ts";
import type { TerminalSessionRecoveryReason } from "../terminal/terminal-session-recovery.ts";

export const maxWorkspacePanes = 4;
export const maxWorkspaceTabs = 16;
export const minimumPaneWeight = 0.2;

export type WorkbenchTabId = string;
export type WorkbenchTabKind = "agent" | "diff" | "terminal";
export type WorkbenchTabNavigation = "first" | "last" | "next" | "previous";
export type PaneSplitAxis = "horizontal" | "vertical";
export type PaneSplitDirection = "down" | "left" | "right" | "up";

export type TerminalTabBinding =
  | {
      reason: "browser-safe-live-terminal-sdk-unavailable";
      state: "unavailable";
    }
  | {
      recovery?: TerminalSessionRecoveryReason;
      state: "projected";
      terminalGeneration: number;
      terminalId: string;
      terminalRevision: string;
    };

export type WorkbenchTab =
  | {
      binding: TerminalTabBinding;
      id: WorkbenchTabId;
      kind: "terminal";
      ordinal: number;
      title: string;
    }
  | {
      id: WorkbenchTabId;
      kind: "agent" | "diff";
      title: string;
    };

export type WorkbenchPane = {
  activeTabId?: WorkbenchTabId;
  id: string;
  tabIds: readonly WorkbenchTabId[];
};

export type WorkbenchLayoutNode =
  | {
      axis: PaneSplitAxis;
      children: readonly [WorkbenchLayoutNode, WorkbenchLayoutNode];
      id: string;
      kind: "split";
      weights: readonly [number, number];
    }
  | { kind: "pane"; paneId: string };

export type WorkbenchState = {
  activePaneId: string;
  maximizedPaneId?: string;
  nextPaneOrdinal: number;
  nextSplitOrdinal: number;
  nextTerminalOrdinal: number;
  terminalCreateFences: readonly string[];
  workbenchLayout: WorkbenchLayoutNode;
  workbenchPanes: readonly WorkbenchPane[];
  workbenchTabs: readonly WorkbenchTab[];
};

export type WorkbenchAction =
  | {
      binding: Extract<TerminalTabBinding, { state: "projected" }>;
      tabId: WorkbenchTabId;
      type: "bind-terminal-tab";
    }
  | { delta: number; splitId: string; type: "resize-workbench-split" }
  | { direction: "next" | "previous"; type: "navigate-workbench-pane" }
  | {
      direction: PaneSplitDirection;
      paneId: string;
      type: "create-terminal-split";
    }
  | {
      kind: "agent" | "diff";
      paneId: string;
      type: "open-workbench-tab";
    }
  | {
      paneId: string;
      tabId: WorkbenchTabId;
      type: "close-workbench-tab";
    }
  | {
      paneId: string;
      tabId: WorkbenchTabId;
      type: "set-workbench-tab";
    }
  | { paneId: string; type: "create-terminal-tab" }
  | { paneId: string; type: "focus-workbench-pane" }
  | { paneId: string; type: "toggle-maximized-pane" }
  | {
      placement: "center" | PaneSplitDirection;
      sourcePaneId: string;
      tabId: WorkbenchTabId;
      targetPaneId: string;
      targetTabId?: WorkbenchTabId;
      type: "drop-workbench-tab";
    }
  | {
      reason: TerminalSessionRecoveryReason;
      tabId: WorkbenchTabId;
      type: "require-terminal-recovery";
    }
  | {
      tabId: WorkbenchTabId;
      type: "clear-terminal-output-recovery";
    }
  | {
      type: "fence-terminal-create";
      workspaceId: string;
    };

export type WorkbenchLayoutSnapshot = {
  activePaneId: string;
  maximizedPaneId?: string;
  paneLimit: number;
  root: WorkbenchLayoutSnapshotNode;
  tabLimit: number;
  tabs: readonly WorkbenchTab[];
  version: 2;
};

export type WorkbenchLayoutSnapshotNode =
  | {
      activeTabId?: WorkbenchTabId;
      kind: "pane";
      paneId: string;
      tabIds: readonly WorkbenchTabId[];
    }
  | {
      axis: PaneSplitAxis;
      children: readonly [
        WorkbenchLayoutSnapshotNode,
        WorkbenchLayoutSnapshotNode,
      ];
      kind: "split";
      splitId: string;
      weights: readonly [number, number];
    };

const unavailableTerminal: TerminalTabBinding = {
  reason: "browser-safe-live-terminal-sdk-unavailable",
  state: "unavailable",
};

export function createWorkbenchState(): WorkbenchState {
  return {
    activePaneId: "pane-1",
    nextPaneOrdinal: 2,
    nextSplitOrdinal: 1,
    nextTerminalOrdinal: 2,
    terminalCreateFences: [],
    workbenchLayout: { kind: "pane", paneId: "pane-1" },
    workbenchPanes: [
      {
        activeTabId: "terminal-1",
        id: "pane-1",
        tabIds: ["terminal-1"],
      },
    ],
    workbenchTabs: [createTerminalTab(1)],
  };
}

export function isWorkbenchAction(
  action: WorkbenchAction | { type: string },
): action is WorkbenchAction {
  return (
    action.type === "close-workbench-tab" ||
    action.type === "bind-terminal-tab" ||
    action.type === "clear-terminal-output-recovery" ||
    action.type === "create-terminal-split" ||
    action.type === "create-terminal-tab" ||
    action.type === "drop-workbench-tab" ||
    action.type === "fence-terminal-create" ||
    action.type === "focus-workbench-pane" ||
    action.type === "navigate-workbench-pane" ||
    action.type === "open-workbench-tab" ||
    action.type === "resize-workbench-split" ||
    action.type === "require-terminal-recovery" ||
    action.type === "set-workbench-tab" ||
    action.type === "toggle-maximized-pane"
  );
}

type WorkbenchNavigationAction = Exclude<
  WorkbenchAction,
  Extract<
    WorkbenchAction,
    {
      type:
        | "bind-terminal-tab"
        | "clear-terminal-output-recovery"
        | "close-workbench-tab"
        | "create-terminal-split"
        | "create-terminal-tab"
        | "drop-workbench-tab"
        | "fence-terminal-create";
    }
  >
>;

export function reduceWorkbenchState(
  state: WorkbenchState,
  action: WorkbenchAction,
): WorkbenchState {
  if (action.type === "bind-terminal-tab")
    return bindTerminalTab(state, action.tabId, action.binding);
  if (action.type === "clear-terminal-output-recovery")
    return clearTerminalOutputRecovery(state, action.tabId);
  if (action.type === "close-workbench-tab")
    return closeWorkbenchTab(state, action.paneId, action.tabId);
  if (action.type === "create-terminal-split")
    return createTerminalSplit(state, action.paneId, action.direction);
  if (action.type === "create-terminal-tab")
    return createTerminalInPane(state, action.paneId);
  if (action.type === "drop-workbench-tab")
    return dropWorkbenchTab(state, action);
  if (action.type === "fence-terminal-create")
    return fenceTerminalCreate(state, action.workspaceId);
  return reduceWorkbenchNavigationState(state, action);
}

function reduceWorkbenchNavigationState(
  state: WorkbenchState,
  action: WorkbenchNavigationAction,
): WorkbenchState {
  switch (action.type) {
    case "focus-workbench-pane":
      return focusPane(state, action.paneId);
    case "navigate-workbench-pane":
      return navigateWorkbenchPane(state, action.direction);
    case "open-workbench-tab":
      return openSingletonTab(state, action.paneId, action.kind);
    case "resize-workbench-split":
      return resizeSplit(state, action.splitId, action.delta);
    case "require-terminal-recovery":
      return requireTerminalRecovery(state, action.tabId, action.reason);
    case "set-workbench-tab":
      return setWorkbenchTab(state, action.paneId, action.tabId);
    case "toggle-maximized-pane":
      return toggleMaximizedPane(state, action.paneId);
    default:
      return state;
  }
}

function navigateWorkbenchPane(
  state: WorkbenchState,
  direction: "next" | "previous",
): WorkbenchState {
  if (state.workbenchPanes.length < 2) return state;
  const currentIndex = state.workbenchPanes.findIndex(
    (pane) => pane.id === state.activePaneId,
  );
  const offset = direction === "next" ? 1 : -1;
  const target =
    state.workbenchPanes[
      (Math.max(currentIndex, 0) + offset + state.workbenchPanes.length) %
        state.workbenchPanes.length
    ];
  return target === undefined ? state : focusPane(state, target.id);
}

export function getActiveWorkbenchPane(state: WorkbenchState) {
  return state.workbenchPanes.find((pane) => pane.id === state.activePaneId);
}

export function getWorkbenchTab(
  state: WorkbenchState,
  tabId: undefined | WorkbenchTabId,
) {
  return tabId === undefined
    ? undefined
    : state.workbenchTabs.find((tab) => tab.id === tabId);
}

export function getActiveWorkbenchTab(state: WorkbenchState) {
  return getWorkbenchTab(state, getActiveWorkbenchPane(state)?.activeTabId);
}

export function getWorkbenchTabNavigationTarget(
  tabIds: readonly WorkbenchTabId[],
  currentTabId: WorkbenchTabId,
  direction: WorkbenchTabNavigation,
) {
  if (tabIds.length === 0) return;
  if (direction === "first") return tabIds[0];
  if (direction === "last") return tabIds.at(-1);
  const currentIndex = tabIds.indexOf(currentTabId);
  if (currentIndex < 0) return tabIds[0];
  const offset = direction === "next" ? 1 : -1;
  return tabIds[(currentIndex + offset + tabIds.length) % tabIds.length];
}

export function getWorkbenchLayoutSnapshot(
  state: WorkbenchState,
): WorkbenchLayoutSnapshot {
  return {
    activePaneId: state.activePaneId,
    ...(state.maximizedPaneId === undefined
      ? {}
      : { maximizedPaneId: state.maximizedPaneId }),
    paneLimit: maxWorkspacePanes,
    root: snapshotNode(state.workbenchLayout, state.workbenchPanes),
    tabLimit: maxWorkspaceTabs,
    tabs: state.workbenchTabs,
    version: 2,
  };
}

function createTerminalTab(ordinal: number): WorkbenchTab {
  return {
    binding: unavailableTerminal,
    id: `terminal-${String(ordinal)}`,
    kind: "terminal",
    ordinal,
    title: `Terminal ${String(ordinal)}`,
  };
}

function bindTerminalTab(
  state: WorkbenchState,
  tabId: WorkbenchTabId,
  binding: Extract<TerminalTabBinding, { state: "projected" }>,
) {
  const tab = getWorkbenchTab(state, tabId);
  if (
    tab?.kind !== "terminal" ||
    !isTerminalIdentifierAllowed(binding.terminalId) ||
    !isTerminalGenerationAllowed(binding.terminalGeneration) ||
    !isTerminalRevisionAllowed(binding.terminalRevision) ||
    state.workbenchTabs.some(
      (candidate) =>
        candidate.kind === "terminal" &&
        candidate.id !== tabId &&
        candidate.binding.state === "projected" &&
        candidate.binding.terminalId === binding.terminalId,
    )
  ) {
    return state;
  }
  return {
    ...state,
    workbenchTabs: state.workbenchTabs.map((candidate) =>
      candidate.id === tabId ? { ...candidate, binding } : candidate,
    ),
  };
}

function fenceTerminalCreate(state: WorkbenchState, workspaceId: string) {
  const normalized = workspaceId.trim();
  if (
    normalized.length === 0 ||
    normalized.length > 128 ||
    state.terminalCreateFences.includes(normalized) ||
    state.terminalCreateFences.length >= maxWorkspaceTabs
  ) {
    return state;
  }
  return {
    ...state,
    terminalCreateFences: [...state.terminalCreateFences, normalized],
  };
}

function requireTerminalRecovery(
  state: WorkbenchState,
  tabId: WorkbenchTabId,
  reason: TerminalSessionRecoveryReason,
) {
  const tab = getWorkbenchTab(state, tabId);
  if (tab?.kind !== "terminal" || tab.binding.state !== "projected")
    return state;
  const recovery =
    tab.binding.recovery === "mutation-outcome-unknown"
      ? tab.binding.recovery
      : reason;
  if (tab.binding.recovery === recovery) return state;
  return {
    ...state,
    workbenchTabs: state.workbenchTabs.map((candidate) =>
      candidate.id === tabId && candidate.kind === "terminal"
        ? { ...candidate, binding: { ...tab.binding, recovery } }
        : candidate,
    ),
  };
}

function clearTerminalOutputRecovery(
  state: WorkbenchState,
  tabId: WorkbenchTabId,
) {
  const tab = getWorkbenchTab(state, tabId);
  if (
    tab?.kind !== "terminal" ||
    tab.binding.state !== "projected" ||
    tab.binding.recovery !== "output-resync-required"
  ) {
    return state;
  }
  const binding: TerminalTabBinding = {
    state: "projected",
    terminalGeneration: tab.binding.terminalGeneration,
    terminalId: tab.binding.terminalId,
    terminalRevision: tab.binding.terminalRevision,
  };
  return {
    ...state,
    workbenchTabs: state.workbenchTabs.map((candidate) =>
      candidate.id === tabId && candidate.kind === "terminal"
        ? { ...candidate, binding }
        : candidate,
    ),
  };
}

function createTerminalInPane(state: WorkbenchState, paneId: string) {
  const pane = findWorkbenchPane(state, paneId);
  if (pane === undefined || state.workbenchTabs.length >= maxWorkspaceTabs) {
    return state;
  }
  const tab = createTerminalTab(state.nextTerminalOrdinal);
  return {
    ...state,
    activePaneId: paneId,
    nextTerminalOrdinal: state.nextTerminalOrdinal + 1,
    workbenchPanes: state.workbenchPanes.map((candidate) =>
      candidate.id === paneId
        ? {
            ...candidate,
            activeTabId: tab.id,
            tabIds: [...candidate.tabIds, tab.id],
          }
        : candidate,
    ),
    workbenchTabs: [...state.workbenchTabs, tab],
  };
}

function createTerminalSplit(
  state: WorkbenchState,
  targetPaneId: string,
  direction: PaneSplitDirection,
) {
  if (!canCreateTerminalSplit(state, targetPaneId)) return state;
  const paneId = `pane-${String(state.nextPaneOrdinal)}`;
  const workbenchLayout = splitLayoutAt(state.workbenchLayout, {
    direction,
    newPaneId: paneId,
    splitId: `split-${String(state.nextSplitOrdinal)}`,
    targetPaneId,
  });
  if (workbenchLayout === undefined) return state;
  const tab = createTerminalTab(state.nextTerminalOrdinal);
  return finishPaneMutation(
    {
      ...state,
      nextPaneOrdinal: state.nextPaneOrdinal + 1,
      nextSplitOrdinal: state.nextSplitOrdinal + 1,
      nextTerminalOrdinal: state.nextTerminalOrdinal + 1,
      workbenchTabs: [...state.workbenchTabs, tab],
    },
    {
      activePaneId: paneId,
      workbenchLayout,
      workbenchPanes: appendPane(state.workbenchPanes, paneId, tab.id),
    },
  );
}

function appendPane(
  panes: readonly WorkbenchPane[],
  paneId: string,
  tabId: WorkbenchTabId,
) {
  return [...panes, { activeTabId: tabId, id: paneId, tabIds: [tabId] }];
}

function canCreateTerminalSplit(state: WorkbenchState, targetPaneId: string) {
  return (
    state.workbenchPanes.length < maxWorkspacePanes &&
    state.workbenchTabs.length < maxWorkspaceTabs &&
    state.workbenchPanes.some((pane) => pane.id === targetPaneId)
  );
}

function openSingletonTab(
  state: WorkbenchState,
  paneId: string,
  kind: "agent" | "diff",
) {
  const existing = state.workbenchTabs.find((tab) => tab.kind === kind);
  if (existing !== undefined) return activateExistingTab(state, existing.id);
  if (
    state.workbenchTabs.length >= maxWorkspaceTabs ||
    !state.workbenchPanes.some((pane) => pane.id === paneId)
  ) {
    return state;
  }
  const tab: WorkbenchTab = {
    id: kind,
    kind,
    title: kind === "agent" ? "Agent" : "Diff",
  };
  return appendTabToPane(state, paneId, tab);
}

function appendTabToPane(
  state: WorkbenchState,
  paneId: string,
  tab: WorkbenchTab,
) {
  return {
    ...state,
    activePaneId: paneId,
    workbenchPanes: state.workbenchPanes.map((pane) =>
      pane.id === paneId
        ? {
            ...pane,
            activeTabId: tab.id,
            tabIds: [...pane.tabIds, tab.id],
          }
        : pane,
    ),
    workbenchTabs: [...state.workbenchTabs, tab],
  };
}

function activateExistingTab(state: WorkbenchState, tabId: WorkbenchTabId) {
  const containingPane = state.workbenchPanes.find((pane) =>
    pane.tabIds.includes(tabId),
  );
  return containingPane === undefined
    ? state
    : setWorkbenchTab(state, containingPane.id, tabId);
}

function setWorkbenchTab(
  state: WorkbenchState,
  paneId: string,
  activeTabId: WorkbenchTabId,
) {
  const pane = findWorkbenchPane(state, paneId);
  if (!pane?.tabIds.includes(activeTabId)) return state;
  return {
    ...state,
    activePaneId: paneId,
    workbenchPanes: state.workbenchPanes.map((candidate) =>
      candidate.id === paneId ? { ...candidate, activeTabId } : candidate,
    ),
  };
}

function focusPane(state: WorkbenchState, paneId: string) {
  return state.workbenchPanes.some((pane) => pane.id === paneId)
    ? { ...state, activePaneId: paneId }
    : state;
}

function toggleMaximizedPane(state: WorkbenchState, paneId: string) {
  if (!state.workbenchPanes.some((pane) => pane.id === paneId)) return state;
  return {
    ...state,
    activePaneId: paneId,
    maximizedPaneId: state.maximizedPaneId === paneId ? undefined : paneId,
  };
}

function closeWorkbenchTab(
  state: WorkbenchState,
  paneId: string,
  tabId: WorkbenchTabId,
) {
  const pane = findWorkbenchPane(state, paneId);
  if (!pane?.tabIds.includes(tabId)) return state;
  const updatedPane = removeTabFromPane(pane, tabId);
  const { removesPane, workbenchLayout, workbenchPanes } = projectClosedTab(
    state,
    paneId,
    updatedPane,
  );
  if (workbenchLayout === undefined || workbenchPanes.length === 0)
    return state;
  const activePaneId = nextActivePaneId({
    paneId,
    remainingPanes: workbenchPanes,
    removesPane,
    state,
  });
  return {
    ...state,
    activePaneId,
    ...(state.maximizedPaneId === paneId ? { maximizedPaneId: undefined } : {}),
    workbenchLayout,
    workbenchPanes,
    workbenchTabs: state.workbenchTabs.filter((tab) => tab.id !== tabId),
  };
}

function findWorkbenchPane(state: WorkbenchState, paneId: string) {
  return state.workbenchPanes.find((candidate) => candidate.id === paneId);
}

function projectClosedTab(
  state: WorkbenchState,
  paneId: string,
  updatedPane: WorkbenchPane,
) {
  const removesPane =
    updatedPane.tabIds.length === 0 && state.workbenchPanes.length > 1;
  return {
    removesPane,
    workbenchLayout: removesPane
      ? removePaneFromLayout(state.workbenchLayout, paneId)
      : state.workbenchLayout,
    workbenchPanes: removesPane
      ? state.workbenchPanes.filter((candidate) => candidate.id !== paneId)
      : state.workbenchPanes.map((candidate) =>
          candidate.id === paneId ? updatedPane : candidate,
        ),
  };
}

function nextActivePaneId(input: {
  paneId: string;
  remainingPanes: readonly WorkbenchPane[];
  removesPane: boolean;
  state: WorkbenchState;
}) {
  const { paneId, remainingPanes, removesPane, state } = input;
  return state.activePaneId === paneId && removesPane
    ? (remainingPanes[0]?.id ?? state.activePaneId)
    : state.activePaneId;
}

function dropWorkbenchTab(
  state: WorkbenchState,
  action: Extract<WorkbenchAction, { type: "drop-workbench-tab" }>,
) {
  const source = state.workbenchPanes.find(
    (pane) => pane.id === action.sourcePaneId,
  );
  const target = state.workbenchPanes.find(
    (pane) => pane.id === action.targetPaneId,
  );
  if (source === undefined || target === undefined) return state;
  if (!source.tabIds.includes(action.tabId)) return state;
  if (
    action.targetTabId !== undefined &&
    !target.tabIds.includes(action.targetTabId)
  ) {
    return state;
  }
  return action.placement === "center"
    ? moveTabToPane(state, action)
    : splitTabIntoPane(state, action);
}

function moveTabToPane(
  state: WorkbenchState,
  action: Extract<WorkbenchAction, { type: "drop-workbench-tab" }>,
) {
  if (action.sourcePaneId === action.targetPaneId) {
    return action.targetTabId === undefined
      ? setWorkbenchTab(state, action.targetPaneId, action.tabId)
      : reorderTabInPane(state, {
          paneId: action.targetPaneId,
          tabId: action.tabId,
          targetTabId: action.targetTabId,
        });
  }
  const panes = state.workbenchPanes
    .map((pane) => moveTabBetweenPanes(pane, action))
    .filter((pane) => pane.tabIds.length > 0);
  const sourceRemoved = panes.length !== state.workbenchPanes.length;
  const workbenchLayout = sourceRemoved
    ? removePaneFromLayout(state.workbenchLayout, action.sourcePaneId)
    : state.workbenchLayout;
  if (workbenchLayout === undefined) return state;
  return finishPaneMutation(state, {
    activePaneId: action.targetPaneId,
    workbenchLayout,
    workbenchPanes: panes,
  });
}

function moveTabBetweenPanes(
  pane: WorkbenchPane,
  action: Extract<WorkbenchAction, { type: "drop-workbench-tab" }>,
) {
  if (pane.id === action.sourcePaneId) {
    return removeTabFromPane(pane, action.tabId);
  }
  if (pane.id === action.targetPaneId) {
    return {
      ...pane,
      activeTabId: action.tabId,
      tabIds: insertTabBefore(pane.tabIds, action.tabId, action.targetTabId),
    };
  }
  return pane;
}

function reorderTabInPane(
  state: WorkbenchState,
  input: {
    paneId: string;
    tabId: WorkbenchTabId;
    targetTabId: WorkbenchTabId;
  },
) {
  const { paneId, tabId, targetTabId } = input;
  if (tabId === targetTabId) return setWorkbenchTab(state, paneId, tabId);
  return {
    ...state,
    activePaneId: paneId,
    workbenchPanes: state.workbenchPanes.map((pane) =>
      pane.id === paneId
        ? {
            ...pane,
            activeTabId: tabId,
            tabIds: insertTabBefore(
              pane.tabIds.filter((candidate) => candidate !== tabId),
              tabId,
              targetTabId,
            ),
          }
        : pane,
    ),
  };
}

function insertTabBefore(
  tabIds: readonly WorkbenchTabId[],
  tabId: WorkbenchTabId,
  targetTabId: undefined | WorkbenchTabId,
) {
  if (targetTabId === undefined) return [...tabIds, tabId];
  const targetIndex = tabIds.indexOf(targetTabId);
  if (targetIndex < 0) return [...tabIds, tabId];
  return [...tabIds.slice(0, targetIndex), tabId, ...tabIds.slice(targetIndex)];
}

function removeTabFromPane(pane: WorkbenchPane, tabId: WorkbenchTabId) {
  const removedIndex = pane.tabIds.indexOf(tabId);
  const tabIds = pane.tabIds.filter((candidate) => candidate !== tabId);
  const activeTabId =
    pane.activeTabId === tabId
      ? tabIds[Math.min(Math.max(removedIndex, 0), tabIds.length - 1)]
      : pane.activeTabId;
  return { ...pane, activeTabId, tabIds };
}

function splitTabIntoPane(
  state: WorkbenchState,
  action: Extract<WorkbenchAction, { type: "drop-workbench-tab" }>,
) {
  if (state.workbenchPanes.length >= maxWorkspacePanes) return state;
  const candidate = prepareSplitCandidate(state, action);
  if (candidate === undefined) return state;
  const { paneId, remainingPanes, workbenchLayout } = candidate;
  return finishPaneMutation(advanceLayoutOrdinals(state), {
    activePaneId: paneId,
    workbenchLayout,
    workbenchPanes: [
      ...remainingPanes,
      { activeTabId: action.tabId, id: paneId, tabIds: [action.tabId] },
    ],
  });
}

function prepareSplitCandidate(
  state: WorkbenchState,
  action: Extract<WorkbenchAction, { type: "drop-workbench-tab" }>,
) {
  const source = state.workbenchPanes.find(
    (pane) => pane.id === action.sourcePaneId,
  );
  if (source?.tabIds.length === 1 && source.id === action.targetPaneId) return;
  const remainingPanes = state.workbenchPanes
    .map((pane) =>
      pane.id === action.sourcePaneId
        ? removeTabFromPane(pane, action.tabId)
        : pane,
    )
    .filter((pane) => pane.tabIds.length > 0);
  const sourceRemoved = remainingPanes.length !== state.workbenchPanes.length;
  const withoutSource = sourceRemoved
    ? removePaneFromLayout(state.workbenchLayout, action.sourcePaneId)
    : state.workbenchLayout;
  if (withoutSource === undefined || action.placement === "center") return;
  const paneId = `pane-${String(state.nextPaneOrdinal)}`;
  const workbenchLayout = splitLayoutAt(withoutSource, {
    direction: action.placement,
    newPaneId: paneId,
    splitId: `split-${String(state.nextSplitOrdinal)}`,
    targetPaneId: action.targetPaneId,
  });
  if (workbenchLayout === undefined) return;
  return { paneId, remainingPanes, workbenchLayout };
}

function advanceLayoutOrdinals(state: WorkbenchState): WorkbenchState {
  return {
    ...state,
    nextPaneOrdinal: state.nextPaneOrdinal + 1,
    nextSplitOrdinal: state.nextSplitOrdinal + 1,
  };
}

function finishPaneMutation(
  state: WorkbenchState,
  mutation: Pick<
    WorkbenchState,
    "activePaneId" | "workbenchLayout" | "workbenchPanes"
  >,
) {
  return {
    ...state,
    activePaneId: mutation.activePaneId,
    maximizedPaneId: undefined,
    workbenchLayout: mutation.workbenchLayout,
    workbenchPanes: mutation.workbenchPanes,
  };
}

type SplitInsertion = {
  direction: PaneSplitDirection;
  newPaneId: string;
  splitId: string;
  targetPaneId: string;
};

function splitLayoutAt(
  node: WorkbenchLayoutNode,
  insertion: SplitInsertion,
): undefined | WorkbenchLayoutNode {
  if (node.kind === "pane") {
    return node.paneId === insertion.targetPaneId
      ? createSplitNode(node, insertion)
      : undefined;
  }
  const first = splitLayoutAt(node.children[0], insertion);
  if (first !== undefined) {
    return { ...node, children: [first, node.children[1]] };
  }
  const second = splitLayoutAt(node.children[1], insertion);
  return second === undefined
    ? undefined
    : { ...node, children: [node.children[0], second] };
}

function createSplitNode(
  target: Extract<WorkbenchLayoutNode, { kind: "pane" }>,
  insertion: SplitInsertion,
): WorkbenchLayoutNode {
  const incoming: WorkbenchLayoutNode = {
    kind: "pane",
    paneId: insertion.newPaneId,
  };
  const incomingFirst =
    insertion.direction === "left" || insertion.direction === "up";
  return {
    axis:
      insertion.direction === "left" || insertion.direction === "right"
        ? "horizontal"
        : "vertical",
    children: incomingFirst ? [incoming, target] : [target, incoming],
    id: insertion.splitId,
    kind: "split",
    weights: [1, 1],
  };
}

function removePaneFromLayout(
  node: WorkbenchLayoutNode,
  paneId: string,
): undefined | WorkbenchLayoutNode {
  if (node.kind === "pane") return node.paneId === paneId ? undefined : node;
  const first = removePaneFromLayout(node.children[0], paneId);
  const second = removePaneFromLayout(node.children[1], paneId);
  if (first === undefined) return second;
  if (second === undefined) return first;
  return { ...node, children: [first, second] };
}

function resizeSplit(state: WorkbenchState, splitId: string, delta: number) {
  if (!Number.isFinite(delta)) return state;
  const workbenchLayout = resizeLayoutNode(
    state.workbenchLayout,
    splitId,
    delta,
  );
  return workbenchLayout === state.workbenchLayout
    ? state
    : { ...state, workbenchLayout };
}

function resizeLayoutNode(
  node: WorkbenchLayoutNode,
  splitId: string,
  delta: number,
): WorkbenchLayoutNode {
  if (node.kind === "pane") return node;
  if (node.id === splitId) {
    const total = node.weights[0] + node.weights[1];
    const first = roundPaneWeight(
      clamp(
        node.weights[0] + delta,
        minimumPaneWeight,
        total - minimumPaneWeight,
      ),
    );
    return { ...node, weights: [first, roundPaneWeight(total - first)] };
  }
  const first = resizeLayoutNode(node.children[0], splitId, delta);
  const second = resizeLayoutNode(node.children[1], splitId, delta);
  return first === node.children[0] && second === node.children[1]
    ? node
    : { ...node, children: [first, second] };
}

function snapshotNode(
  node: WorkbenchLayoutNode,
  panes: readonly WorkbenchPane[],
): WorkbenchLayoutSnapshotNode {
  if (node.kind === "pane") {
    const pane = panes.find((candidate) => candidate.id === node.paneId);
    if (pane === undefined) {
      throw new Error(`Missing workbench pane ${node.paneId}.`);
    }
    return {
      ...(pane.activeTabId === undefined
        ? {}
        : { activeTabId: pane.activeTabId }),
      kind: "pane",
      paneId: pane.id,
      tabIds: pane.tabIds,
    };
  }
  return {
    axis: node.axis,
    children: [
      snapshotNode(node.children[0], panes),
      snapshotNode(node.children[1], panes),
    ],
    kind: "split",
    splitId: node.id,
    weights: node.weights,
  };
}

function clamp(value: number, minimum: number, maximum: number) {
  return Math.min(Math.max(value, minimum), maximum);
}

function roundPaneWeight(value: number) {
  return Math.round(value * 10_000) / 10_000;
}
