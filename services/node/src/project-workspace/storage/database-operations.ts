import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectContextListParameters,
  ProjectContextListResult,
  ProjectContextRecordParameters,
  ProjectContextRecordResult,
  ProjectContextShowParameters,
  ProjectContextShowResult,
  ProjectListParameters,
  ProjectListResult,
  ProjectRegisterParameters,
  ProjectRegisterResult,
  ProjectShowResult,
  WorkspaceContextShowResult,
  WorkspaceListParameters,
  WorkspaceListResult,
  WorkspaceMembershipAttachParameters,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachParameters,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectParameters,
  WorkspaceSelectResult,
  WorkspaceShowResult,
} from "@maiaos/protocol";
import { Effect, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";
import type {
  ContainerRequest,
  ContainerResult,
  ProjectMetadataRequest,
  ProjectMetadataResult,
} from "../contract/index.js";
import type { InspectedRepository } from "../repository/index.js";

import { executeContainerStoreRequest } from "./container-store.js";
import {
  attachWorkspaceMembership,
  selectWorkspace,
  showActiveWorkspaceContext,
} from "./context.js";
import {
  listProjectContext,
  recordProjectContext,
  showProjectContext,
} from "./project-context.js";
import { executeProjectMetadataStoreRequest } from "./project-metadata-store.js";
import {
  attachWorkspaceRepository,
  listProjects,
  listRepositoryRootKeys,
  listWorkspaces,
  registerProject,
  showProject,
  showWorkspace,
} from "./store.js";

export type ProjectWorkspaceDatabaseOperations = {
  readonly attachWorkspaceMembership: (input: {
    readonly actorId: string;
    readonly parameters: WorkspaceMembershipAttachParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<WorkspaceMembershipAttachResult, NodeRuntimeError>;
  readonly attachWorkspaceRepository: (input: {
    readonly actorId: string;
    readonly inspected: InspectedRepository;
    readonly parameters: WorkspaceRepositoryAttachParameters;
    readonly requestDigest: string;
    readonly verifyRepositoryIdentity: Effect.Effect<void, NodeRuntimeError>;
  }) => Effect.Effect<WorkspaceRepositoryAttachResult, NodeRuntimeError>;
  readonly executeContainerRequest: (
    actorId: string,
    request: ContainerRequest,
  ) => Effect.Effect<ContainerResult, NodeRuntimeError>;
  readonly executeProjectMetadataRequest: (
    actorId: string,
    request: ProjectMetadataRequest,
  ) => Effect.Effect<ProjectMetadataResult, NodeRuntimeError>;
  readonly listProjectContext: (
    input: ProjectContextListParameters,
  ) => Effect.Effect<ProjectContextListResult, NodeRuntimeError>;
  readonly listProjects: (
    input: ProjectListParameters,
  ) => Effect.Effect<ProjectListResult, NodeRuntimeError>;
  /** The path key of every registered repository's root. */
  readonly listRepositoryRootKeys: () => Effect.Effect<
    ReadonlySet<string>,
    NodeRuntimeError
  >;
  readonly listWorkspaces: (
    input: WorkspaceListParameters,
  ) => Effect.Effect<WorkspaceListResult, NodeRuntimeError>;
  readonly recordProjectContext: (input: {
    readonly actorId: string;
    readonly parameters: ProjectContextRecordParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ProjectContextRecordResult, NodeRuntimeError>;
  readonly registerProject: (input: {
    readonly actorId: string;
    readonly inspected: InspectedRepository;
    readonly parameters: ProjectRegisterParameters;
    readonly requestDigest: string;
    readonly verifyRepositoryIdentity: Effect.Effect<void, NodeRuntimeError>;
  }) => Effect.Effect<ProjectRegisterResult, NodeRuntimeError>;
  readonly selectWorkspace: (input: {
    readonly actorId: string;
    readonly parameters: WorkspaceSelectParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<WorkspaceSelectResult, NodeRuntimeError>;
  readonly showActiveWorkspaceContext: () => Effect.Effect<
    WorkspaceContextShowResult,
    NodeRuntimeError
  >;
  readonly showProject: (
    projectId: string,
  ) => Effect.Effect<ProjectShowResult, NodeRuntimeError>;
  readonly showProjectContext: (
    input: ProjectContextShowParameters,
  ) => Effect.Effect<ProjectContextShowResult, NodeRuntimeError>;
  readonly showWorkspace: (
    workspaceId: string,
  ) => Effect.Effect<WorkspaceShowResult, NodeRuntimeError>;
};

const makeProjectContextDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  ProjectWorkspaceDatabaseOperations,
  "listProjectContext" | "recordProjectContext" | "showProjectContext"
> => ({
  listProjectContext: (input) =>
    wrapStoreRead(() => listProjectContext(database, input)),
  recordProjectContext: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      recordProjectContext(database, input, recordedAt),
    ),
  showProjectContext: (input) =>
    wrapStoreRead(() => showProjectContext(database, input)),
});

const makeProjectReadDatabaseOperations = (
  database: DatabaseSync,
): Pick<
  ProjectWorkspaceDatabaseOperations,
  | "listProjects"
  | "listRepositoryRootKeys"
  | "listWorkspaces"
  | "showActiveWorkspaceContext"
  | "showProject"
  | "showWorkspace"
> => ({
  listProjects: (input) => wrapStoreRead(() => listProjects(database, input)),
  listRepositoryRootKeys: () =>
    wrapStoreRead(() => listRepositoryRootKeys(database)),
  listWorkspaces: (input) =>
    wrapStoreRead(() => listWorkspaces(database, input)),
  showActiveWorkspaceContext: () =>
    wrapStoreRead(() => showActiveWorkspaceContext(database)),
  showProject: (projectId) =>
    wrapStoreRead(() => showProject(database, projectId)),
  showWorkspace: (workspaceId) =>
    wrapStoreRead(() => showWorkspace(database, workspaceId)),
});

const makeProjectMutationDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  ProjectWorkspaceDatabaseOperations,
  | "attachWorkspaceMembership"
  | "attachWorkspaceRepository"
  | "registerProject"
  | "selectWorkspace"
> => ({
  attachWorkspaceMembership: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      attachWorkspaceMembership(database, input, recordedAt),
    ),
  attachWorkspaceRepository: (input) =>
    wrapStoreWrite(semaphore, input.verifyRepositoryIdentity, (recordedAt) =>
      attachWorkspaceRepository(database, input, recordedAt),
    ),
  registerProject: (input) =>
    wrapStoreWrite(semaphore, input.verifyRepositoryIdentity, (recordedAt) =>
      registerProject(database, input, recordedAt),
    ),
  selectWorkspace: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      selectWorkspace(database, input, recordedAt),
    ),
});

export const makeProjectWorkspaceDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectWorkspaceDatabaseOperations => ({
  executeContainerRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      executeContainerStoreRequest(
        { actorId, database, now: recordedAt },
        request,
      ),
    ),
  executeProjectMetadataRequest: (actorId, request) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      executeProjectMetadataStoreRequest(
        { actorId, database, now: recordedAt },
        request,
      ),
    ),
  ...makeProjectContextDatabaseOperations(database, semaphore),
  ...makeProjectMutationDatabaseOperations(database, semaphore),
  ...makeProjectReadDatabaseOperations(database),
});
