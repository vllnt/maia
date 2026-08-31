import {
  type ActivityItem,
  type FixtureView,
  type PrototypeFixture,
  prototypeFixture,
} from "./workspace-fixture.ts";
import {
  createWorkbenchState,
  getActiveWorkbenchTab,
  isWorkbenchAction,
  reduceWorkbenchState,
  type WorkbenchAction,
  type WorkbenchState,
} from "./workspace-pane-model.ts";

export type {
  PaneSplitAxis,
  PaneSplitDirection,
  WorkbenchLayoutNode,
  WorkbenchPane,
  WorkbenchTab,
  WorkbenchTabId,
  WorkbenchTabKind,
  WorkbenchTabNavigation,
} from "./workspace-pane-model.ts";
export {
  getWorkbenchTabNavigationTarget,
  maxWorkspacePanes,
  maxWorkspaceTabs,
} from "./workspace-pane-model.ts";

export const activityLimit = 100;
export const steerDraftLimit = 2000;

export type MobileTab = "projects" | "review" | "terminal" | "work";
export type ReviewTab = "approval" | "diff";
export type ApprovalState = "approved" | "denied" | "pending";
export type RunState = "interrupted" | "streaming" | "waiting";

export type WorkspaceState = WorkbenchState & {
  activity: readonly ActivityItem[];
  approvalState: ApprovalState;
  fixtureView: FixtureView;
  lastNotice: string;
  mobileTab: MobileTab;
  reviewTab: ReviewTab;
  runState: RunState;
  selectedProjectId: string;
  selectedSessionId?: string;
  steerDraft: string;
  streamCursor: number;
};

export type WorkspaceAction =
  | WorkbenchAction
  | { item: ActivityItem; type: "append-activity" }
  | { projectId: string; type: "select-project" }
  | { sessionId: string; type: "select-session" }
  | { tab: MobileTab; type: "set-mobile-tab" }
  | { tab: ReviewTab; type: "set-review-tab" }
  | { type: "approve" }
  | { type: "deny" }
  | { type: "interrupt" }
  | { type: "resume" }
  | { type: "retry" }
  | { type: "set-steer-draft"; value: string }
  | { type: "set-view"; view: FixtureView }
  | { type: "steer" }
  | { type: "stream-tick" };

type WorkflowAction = Exclude<
  WorkspaceAction,
  | WorkbenchAction
  | { type: "append-activity" }
  | { type: "select-project" }
  | { type: "select-session" }
  | { type: "set-mobile-tab" }
  | { type: "set-review-tab" }
  | { type: "set-steer-draft" }
  | { type: "set-view" }
>;

export function createWorkspaceState(
  fixture: PrototypeFixture = prototypeFixture,
): WorkspaceState {
  const firstProject = fixture.projects[0];

  if (firstProject === undefined) {
    throw new Error("The prototype fixture needs at least one project.");
  }

  return {
    ...createWorkbenchState(),
    activity: fixture.initialActivity,
    approvalState: "pending",
    fixtureView: "live",
    lastNotice: "Streaming fixture activity.",
    mobileTab: "work",
    reviewTab: "approval",
    runState: "streaming",
    selectedProjectId: firstProject.id,
    selectedSessionId: firstProject.sessions[0]?.id,
    steerDraft: "",
    streamCursor: 0,
  };
}

function appendBoundedActivity(
  activity: readonly ActivityItem[],
  item: ActivityItem,
): readonly ActivityItem[] {
  return [...activity, item].slice(-activityLimit);
}

export function workspaceReducer(
  state: WorkspaceState,
  action: WorkspaceAction,
): WorkspaceState {
  if (isWorkbenchAction(action)) {
    const workbench = reduceWorkbenchState(state, action);
    const activeTab = getActiveWorkbenchTab(workbench);
    return {
      ...state,
      ...workbench,
      reviewTab: activeTab?.kind === "diff" ? "diff" : state.reviewTab,
    };
  }
  if (action.type === "append-activity") {
    return appendActivity(state, action.item);
  }
  if (action.type === "select-project") {
    return selectProject(state, action.projectId);
  }
  if (action.type === "select-session") {
    return selectSession(state, action.sessionId);
  }
  return reducePresentationAction(state, action);
}

function reducePresentationAction(
  state: WorkspaceState,
  action: Exclude<
    WorkspaceAction,
    | WorkbenchAction
    | { type: "append-activity" }
    | { type: "select-project" }
    | { type: "select-session" }
  >,
): WorkspaceState {
  if (action.type === "set-mobile-tab")
    return { ...state, mobileTab: action.tab };
  if (action.type === "set-review-tab")
    return { ...state, reviewTab: action.tab };
  if (action.type === "set-steer-draft")
    return setSteerDraft(state, action.value);
  if (action.type === "set-view") return setFixtureView(state, action.view);
  return reduceWorkflowAction(state, action);
}

function setSteerDraft(state: WorkspaceState, value: string) {
  return { ...state, steerDraft: value.slice(0, steerDraftLimit) };
}

function reduceWorkflowAction(state: WorkspaceState, action: WorkflowAction) {
  switch (action.type) {
    case "approve":
      return approveFixture(state);
    case "deny":
      return denyFixture(state);
    case "interrupt":
      return updateRunState(
        state,
        "interrupted",
        "Interrupted this fixture turn.",
      );
    case "resume":
      return updateRunState(state, "streaming", "Resumed this fixture turn.");
    case "retry":
      return setFixtureView(
        state,
        "loading",
        "Retrying fixture session history.",
      );
    case "steer":
      return steerFixture(state);
    case "stream-tick":
      return streamFixture(state);
  }
}

function appendActivity(
  state: WorkspaceState,
  item: ActivityItem,
): WorkspaceState {
  return { ...state, activity: appendBoundedActivity(state.activity, item) };
}

function approveFixture(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    approvalState: "approved",
    lastNotice: "Approved once for this fixture command.",
    runState: "streaming",
  };
}

function denyFixture(state: WorkspaceState): WorkspaceState {
  return {
    ...state,
    approvalState: "denied",
    lastNotice: "Denied the fixture command.",
    runState: "waiting",
  };
}

function selectProject(
  state: WorkspaceState,
  projectId: string,
): WorkspaceState {
  const project = prototypeFixture.projects.find(
    (candidate) => candidate.id === projectId,
  );
  if (project === undefined) return state;
  return {
    ...state,
    fixtureView: project.sessions.length === 0 ? "empty" : "live",
    lastNotice: `Selected ${project.name}.`,
    selectedProjectId: project.id,
    selectedSessionId: project.sessions[0]?.id,
  };
}

function selectSession(
  state: WorkspaceState,
  selectedSessionId: string,
): WorkspaceState {
  return {
    ...state,
    fixtureView: "live",
    lastNotice: "Selected a fixture session.",
    mobileTab: "work",
    selectedSessionId,
  };
}

function setFixtureView(
  state: WorkspaceState,
  fixtureView: FixtureView,
  lastNotice = `Showing the ${fixtureView} fixture state.`,
): WorkspaceState {
  return { ...state, fixtureView, lastNotice };
}

function updateRunState(
  state: WorkspaceState,
  runState: RunState,
  lastNotice: string,
) {
  return { ...state, lastNotice, runState };
}

function steerFixture(state: WorkspaceState): WorkspaceState {
  const direction = state.steerDraft.trim();
  if (direction.length === 0) {
    return {
      ...state,
      lastNotice: "Write a direction before steering this turn.",
    };
  }
  return {
    ...state,
    activity: appendBoundedActivity(state.activity, {
      detail: direction,
      id: `steer-${String(state.activity.length + 1)}`,
      kind: "system",
      label: "Steer queued",
      time: "Now",
    }),
    lastNotice: "Queued the steer in fixture state.",
    steerDraft: "",
  };
}

function streamFixture(state: WorkspaceState): WorkspaceState {
  const item = prototypeFixture.streamFrames[state.streamCursor];
  if (item === undefined || state.runState !== "streaming") return state;
  return {
    ...state,
    activity: appendBoundedActivity(state.activity, item),
    streamCursor: state.streamCursor + 1,
  };
}

export function getSelectedProject(state: WorkspaceState) {
  return prototypeFixture.projects.find(
    (project) => project.id === state.selectedProjectId,
  );
}

export function getSelectedSession(state: WorkspaceState) {
  const project = getSelectedProject(state);
  return project?.sessions.find(
    (session) => session.id === state.selectedSessionId,
  );
}
