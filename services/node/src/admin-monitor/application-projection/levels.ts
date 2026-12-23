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

import type { NodeRuntimeError } from "../../runtime/errors/index.js";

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

export type Session = SessionListResult["items"][number];

export type Run = OrchestrationRunListResult["items"][number];

export type Task = OrchestrationTaskListResult["items"][number];

export type Dispatch = OrchestrationDispatchShowResult["dispatch"];

export type Profile = ExecutionCatalogGetResult["profiles"][number];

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

export const key = (kind: string, id: string): string => `${kind}:${id}`;

export const edge = (from: string, kind: string, to: string) => ({
  from,
  kind,
  to,
});

export const hasNext = (pages: readonly { readonly nextCursor?: string }[]) =>
  pages.some((page) => page.nextCursor !== undefined);
