import type {
  ExecutionCatalogGetResult,
  LocalNodeStatusResult,
  OrchestrationDispatchShowResult,
  OrchestrationRunListResult,
  OrchestrationTaskListResult,
  ProjectListResult,
  SessionListResult,
  WorkspaceExecutionShowResult,
  WorkspaceListResult,
} from "@maiaos/protocol";
import type { Effect } from "effect";

import type { NodeRuntimeError } from "../runtime/errors/index.js";

export const PROJECT_LIMIT = 8;
export const WORKSPACE_LIMIT = 16;
export const SESSION_LIMIT = 24;
export const RUN_LIMIT = 16;
export const TASK_LIMIT = 32;
export const EXPANSION_LIMIT = 1;
export const MAX_APPLICATION_READS = 12;
export const CHILD_PAGE_LIMIT = 8;
export const RUN_PAGE_LIMIT = 4;
export const TASK_PAGE_LIMIT = 4;

type Read<T> = () => Effect.Effect<T, NodeRuntimeError>;
type ReadById<T> = (id: string) => Effect.Effect<T, NodeRuntimeError>;
export type AdminMonitorApplicationReads = {
  readonly catalog: Read<ExecutionCatalogGetResult>;
  readonly dispatch: ReadById<OrchestrationDispatchShowResult>;
  readonly execution: ReadById<WorkspaceExecutionShowResult>;
  readonly projects: Read<ProjectListResult>;
  readonly runs: ReadById<OrchestrationRunListResult>;
  readonly sessions: ReadById<SessionListResult>;
  readonly status: Read<LocalNodeStatusResult>;
  readonly tasks: ReadById<OrchestrationTaskListResult>;
  readonly workspaces: ReadById<WorkspaceListResult>;
};

type Root = {
  readonly catalog: ExecutionCatalogGetResult;
  readonly projects: ProjectListResult;
  readonly status: LocalNodeStatusResult;
};
type ProjectChildren = {
  readonly sessions: SessionListResult;
  readonly workspaces: WorkspaceListResult;
};
type WorkspaceChildren = {
  readonly execution: WorkspaceExecutionShowResult;
  readonly runs: OrchestrationRunListResult;
};
type RunChildren = {
  readonly dispatch: OrchestrationDispatchShowResult;
  readonly tasks: OrchestrationTaskListResult;
};
export type Project = ProjectListResult["items"][number];
export type Workspace = WorkspaceListResult["items"][number];
type Session = SessionListResult["items"][number];
export type Run = OrchestrationRunListResult["items"][number];
type Task = OrchestrationTaskListResult["items"][number];
type Dispatch = OrchestrationDispatchShowResult["dispatch"];
type Profile = ExecutionCatalogGetResult["profiles"][number];
export type ProjectLevel = {
  readonly allSessions: readonly Session[];
  readonly allWorkspaces: readonly Workspace[];
  readonly expanded: readonly Project[];
  readonly pages: readonly ProjectChildren[];
};
export type WorkspaceLevel = {
  readonly allRuns: readonly Run[];
  readonly expanded: readonly Workspace[];
  readonly pages: readonly WorkspaceChildren[];
};
export type RunLevel = {
  readonly allTasks: readonly Task[];
  readonly expanded: readonly Run[];
  readonly pages: readonly RunChildren[];
};
export type Data = {
  readonly allRuns: readonly Run[];
  readonly allSessions: readonly Session[];
  readonly allTasks: readonly Task[];
  readonly allWorkspaces: readonly Workspace[];
  readonly applicationReadCount: number;
  readonly dispatches: readonly Dispatch[];
  readonly execution: readonly WorkspaceExecutionShowResult[];
  readonly expandedProjectCount: number;
  readonly expandedRunCount: number;
  readonly expandedWorkspaceCount: number;
  readonly perProject: readonly ProjectChildren[];
  readonly perRun: readonly RunChildren[];
  readonly perWorkspace: readonly WorkspaceChildren[];
  readonly profiles: readonly Profile[];
  readonly projects: readonly Project[];
  readonly root: Root;
  readonly runs: readonly Run[];
  readonly sessions: readonly Session[];
  readonly tasks: readonly Task[];
  readonly workspaces: readonly Workspace[];
};

const key = (kind: string, id: string): string => `${kind}:${id}`;
const edge = (from: string, kind: string, to: string) => ({ from, kind, to });
const hasNext = (pages: readonly { readonly nextCursor?: string }[]) =>
  pages.some((page) => page.nextCursor !== undefined);

const activity = (data: Data) =>
  [
    ...data.sessions.map((item) => ({
      id: item.id,
      kind: "session",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.runs.map((item) => ({
      id: item.id,
      kind: "run",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.tasks.map((item) => ({
      id: item.id,
      kind: "task",
      observedAt: item.updatedAt,
      state: item.state,
    })),
    ...data.dispatches.map((item) => ({
      id: item.id,
      kind: "dispatch",
      observedAt: item.updatedAt,
      state: item.state,
    })),
  ]
    .toSorted((a, b) => b.observedAt.localeCompare(a.observedAt))
    .slice(0, 12);

const rootNodes = (status: LocalNodeStatusResult) => [
  {
    durability: "ephemeral",
    id: status.instanceId,
    key: key("node-instance", status.instanceId),
    kind: "node-instance",
    state: status.lifecycle,
  },
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("node", "unavailable"),
    kind: "node",
    reason: "durable_node_identity_unavailable",
  },
];
const projectNodes = (items: readonly Project[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("project", item.id),
    kind: "project",
    revision: item.revision,
  }));
const workspaceNodes = (items: readonly Workspace[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("workspace", item.id),
    kind: "workspace",
    revision: item.revision,
    state: item.state,
  }));
const sessionNodes = (items: readonly Session[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("session", item.id),
    kind: "session",
    revision: item.revision,
    state: item.state,
  }));
const runNodes = (items: readonly Run[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("run", item.id),
    kind: "run",
    revision: item.revision,
    state: item.state,
  }));
const taskNodes = (items: readonly Task[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("task", item.id),
    kind: "task",
    revision: item.revision,
    state: item.state,
  }));
const dispatchNodes = (items: readonly Dispatch[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("dispatch", item.id),
    kind: "dispatch",
    revision: item.revision,
    state: item.state,
  }));
const profileNodes = (items: readonly Profile[]) =>
  items.map((item) => ({
    id: item.id,
    key: key("execution-profile", item.id),
    kind: "execution-profile",
    providerId: item.providerId,
    revision: item.revision,
  }));
const unavailableNodes = () => [
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("execution-instance", "unavailable"),
    kind: "execution-instance",
    reason: "execution_instances_unimplemented",
  },
  {
    availability: "unavailable",
    id: "unavailable",
    key: key("runtime-process", "unavailable"),
    kind: "runtime-process",
    reason: "runtime_process_identity_unavailable",
  },
];
const nodes = (data: Data) => [
  ...rootNodes(data.root.status),
  ...projectNodes(data.projects),
  ...workspaceNodes(data.workspaces),
  ...sessionNodes(data.sessions),
  ...runNodes(data.runs),
  ...taskNodes(data.tasks),
  ...dispatchNodes(data.dispatches),
  ...profileNodes(data.profiles),
  ...unavailableNodes(),
];

const structureEdges = (data: Data) => [
  ...data.projects.map((item) =>
    edge(
      key("node-instance", data.root.status.instanceId),
      "observes-project",
      key("project", item.id),
    ),
  ),
  ...data.workspaces.map((item) =>
    edge(key("project", item.projectId), "owns", key("workspace", item.id)),
  ),
  ...data.sessions.map((item) =>
    edge(
      key("workspace", item.workspaceId),
      "has-session",
      key("session", item.id),
    ),
  ),
];
const orchestrationEdges = (data: Data) => [
  ...data.runs.map((item) =>
    edge(key("workspace", item.workspaceId), "has-run", key("run", item.id)),
  ),
  ...data.tasks.map((item) =>
    edge(key("run", item.runId), "has-task", key("task", item.id)),
  ),
  ...data.dispatches.map((item) =>
    edge(key("run", item.runId), "has-dispatch", key("dispatch", item.id)),
  ),
];
const executionEdges = (data: Data) =>
  data.execution.map((item) =>
    edge(
      key("workspace", item.workspace.id),
      `${item.resolution.status}:${item.resolution.reason}`,
      key("execution-profile", item.resolution.selectedProfileId),
    ),
  );
const edges = (data: Data) => [
  ...structureEdges(data),
  ...orchestrationEdges(data),
  ...executionEdges(data),
];

const truncated = (data: Data) => ({
  projects: data.root.projects.nextCursor !== undefined,
  runs:
    data.workspaces.length > data.expandedWorkspaceCount ||
    data.allRuns.length > RUN_LIMIT ||
    hasNext(data.perWorkspace.map((page) => page.runs)),
  sessions:
    data.projects.length > data.expandedProjectCount ||
    data.allSessions.length > SESSION_LIMIT ||
    hasNext(data.perProject.map((page) => page.sessions)),
  tasks:
    data.runs.length > data.expandedRunCount ||
    data.allTasks.length > TASK_LIMIT ||
    hasNext(data.perRun.map((page) => page.tasks)),
  workspaces:
    data.projects.length > data.expandedProjectCount ||
    data.allWorkspaces.length > WORKSPACE_LIMIT ||
    hasNext(data.perProject.map((page) => page.workspaces)),
});

const summary = (data: Data) => ({
  applicationReadCount: data.applicationReadCount,
  applicationReadLimit: MAX_APPLICATION_READS,
  counts: {
    dispatches: data.dispatches.length,
    executionProfiles: data.profiles.length,
    projects: data.projects.length,
    runs: data.runs.length,
    sessions: data.sessions.length,
    tasks: data.tasks.length,
    workspaces: data.workspaces.length,
  },
  health: data.root.status.lifecycle,
  node: {
    instanceId: data.root.status.instanceId,
    lifecycle: data.root.status.lifecycle,
    processPressure: data.root.status.processResources.pressure,
    profile: data.root.status.profile,
    storageIntegrity: data.root.status.storage.integrity,
  },
  orchestration: data.runs.length,
  projectCount: data.projects.length,
  resourcePressure: data.root.status.processResources.pressure,
  runtimeCount: data.profiles.length,
  sessionCount: data.sessions.length,
  truncated: truncated(data),
});

export const projection = (data: Data) => ({
  activity: activity(data),
  graph: { edges: edges(data), nodes: nodes(data) },
  projects: data.projects.map((item) => ({
    id: item.id,
    name: item.name,
    revision: item.revision,
    status: "available",
  })),
  runtimes: data.profiles.map((item) => ({
    id: item.id,
    kind: "execution-profile",
    name: item.name,
    status: "unavailable",
  })),
  sessions: data.sessions.map((item) => ({
    id: item.id,
    revision: item.revision,
    state: item.state,
  })),
  summary: summary(data),
});
