import type { DatabaseSync } from "node:sqlite";

import type {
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

import type { NodeRuntimeError } from "../runtime/errors.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/store-effect.js";

import type { InspectedRepository } from "./repository/inspector.js";
import {
  attachWorkspaceMembership,
  selectWorkspace,
  showActiveWorkspaceContext,
} from "./storage/context.js";
import {
  attachWorkspaceRepository,
  listProjects,
  listWorkspaces,
  registerProject,
  showProject,
  showWorkspace,
} from "./storage/store.js";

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
  readonly listProjects: (
    input: ProjectListParameters,
  ) => Effect.Effect<ProjectListResult, NodeRuntimeError>;
  readonly listWorkspaces: (
    input: WorkspaceListParameters,
  ) => Effect.Effect<WorkspaceListResult, NodeRuntimeError>;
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
  readonly showWorkspace: (
    workspaceId: string,
  ) => Effect.Effect<WorkspaceShowResult, NodeRuntimeError>;
};

export const makeProjectWorkspaceDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ProjectWorkspaceDatabaseOperations => ({
  attachWorkspaceMembership: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      attachWorkspaceMembership(database, input, recordedAt),
    ),
  attachWorkspaceRepository: (input) =>
    wrapStoreWrite(semaphore, input.verifyRepositoryIdentity, (recordedAt) =>
      attachWorkspaceRepository(database, input, recordedAt),
    ),
  listProjects: (input) => wrapStoreRead(() => listProjects(database, input)),
  listWorkspaces: (input) =>
    wrapStoreRead(() => listWorkspaces(database, input)),
  registerProject: (input) =>
    wrapStoreWrite(semaphore, input.verifyRepositoryIdentity, (recordedAt) =>
      registerProject(database, input, recordedAt),
    ),
  selectWorkspace: (input) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      selectWorkspace(database, input, recordedAt),
    ),
  showActiveWorkspaceContext: () =>
    wrapStoreRead(() => showActiveWorkspaceContext(database)),
  showProject: (projectId) =>
    wrapStoreRead(() => showProject(database, projectId)),
  showWorkspace: (workspaceId) =>
    wrapStoreRead(() => showWorkspace(database, workspaceId)),
});
