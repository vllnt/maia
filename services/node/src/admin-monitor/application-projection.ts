import { Effect } from "effect";

import { makeNodeRuntimeError } from "../runtime/errors/index.js";

import {
  type AdminMonitorApplicationReads,
  CHILD_PAGE_LIMIT,
  type Data,
  EXPANSION_LIMIT,
  MAX_APPLICATION_READS,
  type Project,
  PROJECT_LIMIT,
  projection,
  type ProjectLevel,
  type Run,
  RUN_LIMIT,
  RUN_PAGE_LIMIT,
  type RunLevel,
  SESSION_LIMIT,
  TASK_LIMIT,
  TASK_PAGE_LIMIT,
  type Workspace,
  WORKSPACE_LIMIT,
  type WorkspaceLevel,
} from "./application-graph.js";
import type { AdminMonitorSnapshotReader } from "./projection.js";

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

export type { AdminMonitorApplicationReads } from "./application-graph.js";
