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
import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";

import type { AdminMonitorSnapshotReader } from "./projection.js";

const PROJECT_LIMIT = 8;
const WORKSPACE_LIMIT = 16;
const SESSION_LIMIT = 24;
const RUN_LIMIT = 16;
const TASK_LIMIT = 32;
const EXPANSION_LIMIT = 1;
const MAX_APPLICATION_READS = 12;
const CHILD_PAGE_LIMIT = 8;
const RUN_PAGE_LIMIT = 4;
const TASK_PAGE_LIMIT = 4;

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
type Project = ProjectListResult["items"][number];
type Workspace = WorkspaceListResult["items"][number];
type Session = SessionListResult["items"][number];
type Run = OrchestrationRunListResult["items"][number];
type Task = OrchestrationTaskListResult["items"][number];
type Dispatch = OrchestrationDispatchShowResult["dispatch"];
type Profile = ExecutionCatalogGetResult["profiles"][number];
type ProjectLevel = {
  readonly allSessions: readonly Session[];
  readonly allWorkspaces: readonly Workspace[];
  readonly expanded: readonly Project[];
  readonly pages: readonly ProjectChildren[];
};
type WorkspaceLevel = {
  readonly allRuns: readonly Run[];
  readonly expanded: readonly Workspace[];
  readonly pages: readonly WorkspaceChildren[];
};
type RunLevel = {
  readonly allTasks: readonly Task[];
  readonly expanded: readonly Run[];
  readonly pages: readonly RunChildren[];
};
type Data = {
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
const childrenForProject = (reads: AdminMonitorApplicationReads, id: string) =>
  Effect.all(
    { sessions: reads.sessions(id), workspaces: reads.workspaces(id) },
    { concurrency: 2 },
  );
const childrenForWorkspace = (
  reads: AdminMonitorApplicationReads,
  id: string,
) =>
  Effect.all(
    { execution: reads.execution(id), runs: reads.runs(id) },
    { concurrency: 2 },
  );
const childrenForRun = (reads: AdminMonitorApplicationReads, id: string) =>
  Effect.all(
    { dispatch: reads.dispatch(id), tasks: reads.tasks(id) },
    { concurrency: 2 },
  );
const readRoot = (reads: AdminMonitorApplicationReads) =>
  Effect.all(
    {
      catalog: reads.catalog(),
      projects: reads.projects(),
      status: reads.status(),
    },
    { concurrency: 3 },
  );

const readProjects = Effect.fn("AdminMonitor.readProjects")(function* (
  reads: AdminMonitorApplicationReads,
  projects: readonly Project[],
) {
  const expanded = projects.slice(0, EXPANSION_LIMIT);
  const pages = yield* Effect.forEach(
    expanded,
    (item) => childrenForProject(reads, item.id),
    { concurrency: 4 },
  );
  const allWorkspaces = pages.flatMap((page) => page.workspaces.items);
  const allSessions = pages.flatMap((page) => page.sessions.items);
  return { allSessions, allWorkspaces, expanded, pages };
});

const readWorkspaces = Effect.fn("AdminMonitor.readWorkspaces")(function* (
  reads: AdminMonitorApplicationReads,
  workspaces: readonly Workspace[],
) {
  const expanded = workspaces.slice(0, EXPANSION_LIMIT);
  const pages = yield* Effect.forEach(
    expanded,
    (item) => childrenForWorkspace(reads, item.id),
    { concurrency: 4 },
  );
  const allRuns = pages.flatMap((page) => page.runs.items);
  return { allRuns, expanded, pages };
});

const readRuns = Effect.fn("AdminMonitor.readRuns")(function* (
  reads: AdminMonitorApplicationReads,
  runs: readonly Run[],
) {
  const expanded = runs.slice(0, EXPANSION_LIMIT);
  const pages = yield* Effect.forEach(
    expanded,
    (item) => childrenForRun(reads, item.id),
    { concurrency: 4 },
  );
  const allTasks = pages.flatMap((page) => page.tasks.items);
  return { allTasks, expanded, pages };
});

const coverageData = (
  project: ProjectLevel,
  workspace: WorkspaceLevel,
  run: RunLevel,
) => ({
  allRuns: workspace.allRuns,
  allSessions: project.allSessions,
  allTasks: run.allTasks,
  allWorkspaces: project.allWorkspaces,
  applicationReadCount:
    3 +
    project.expanded.length * 2 +
    workspace.expanded.length * 2 +
    run.expanded.length * 2,
  expandedProjectCount: project.expanded.length,
  expandedRunCount: run.expanded.length,
  expandedWorkspaceCount: workspace.expanded.length,
});

const pageData = (
  project: ProjectLevel,
  workspace: WorkspaceLevel,
  run: RunLevel,
) => ({
  dispatches: run.pages.map((page) => page.dispatch.dispatch),
  execution: workspace.pages.map((page) => page.execution),
  perProject: project.pages,
  perRun: run.pages,
  perWorkspace: workspace.pages,
});

const collect = Effect.fn("AdminMonitor.collectSnapshot")(function* (
  reads: AdminMonitorApplicationReads,
) {
  const root = yield* readRoot(reads);
  const projects = root.projects.items;
  const project = yield* readProjects(reads, projects);
  const workspaces = project.allWorkspaces.slice(0, WORKSPACE_LIMIT);
  const sessions = project.allSessions.slice(0, SESSION_LIMIT);
  const workspace = yield* readWorkspaces(reads, workspaces);
  const runs = workspace.allRuns.slice(0, RUN_LIMIT);
  const run = yield* readRuns(reads, runs);
  return {
    ...coverageData(project, workspace, run),
    ...pageData(project, workspace, run),
    profiles: root.catalog.profiles,
    projects,
    root,
    runs,
    sessions,
    tasks: run.allTasks.slice(0, TASK_LIMIT),
    workspaces,
  } satisfies Data;
});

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

const projection = (data: Data) => ({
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
    runtime: item.runtime,
    state: item.state,
  })),
  summary: summary(data),
});

const readSnapshot = Effect.fn("AdminMonitor.readApplicationSnapshot")(
  function* (reads: AdminMonitorApplicationReads) {
    const data = yield* collect(reads);
    if (data.applicationReadCount > MAX_APPLICATION_READS) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "internal_error",
          "Admin monitor application read budget exceeded.",
        ),
      );
    }
    return projection(data);
  },
);

export const makeAdminMonitorSnapshotReader =
  (reads: AdminMonitorApplicationReads): AdminMonitorSnapshotReader =>
  () =>
    readSnapshot(reads);

export const adminMonitorReadLimits = {
  childPage: CHILD_PAGE_LIMIT,
  projects: PROJECT_LIMIT,
  runPage: RUN_PAGE_LIMIT,
  taskPage: TASK_PAGE_LIMIT,
  total: MAX_APPLICATION_READS,
} as const;
