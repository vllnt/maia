import type { DatabaseSync } from "node:sqlite";

import type {
  ProjectListParameters,
  ProjectListResult,
  ProjectRegisterParameters,
  ProjectRegisterResult,
  ProjectShowResult,
  WorkspaceListParameters,
  WorkspaceListResult,
  WorkspaceRepositoryAttachParameters,
  WorkspaceRepositoryAttachResult,
  WorkspaceShowResult,
} from "@maiaos/protocol";
import type { Effect, Semaphore } from "effect";

import type { NodeRuntimeError } from "../runtime/errors.js";
import { wrapStoreRead, wrapStoreWrite } from "../storage/store-effect.js";

import type { InspectedRepository } from "./repository/inspector.js";
import {
  attachWorkspaceRepository,
  listProjects,
  listWorkspaces,
  registerProject,
  showProject,
  showWorkspace,
} from "./storage/store.js";

export type ProjectWorkspaceDatabaseOperations = {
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
  showProject: (projectId) =>
    wrapStoreRead(() => showProject(database, projectId)),
  showWorkspace: (workspaceId) =>
    wrapStoreRead(() => showWorkspace(database, workspaceId)),
});
