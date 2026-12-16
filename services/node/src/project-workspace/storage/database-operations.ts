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
import { Effect, Option, type Semaphore } from "effect";

import type { NodeRuntimeError } from "../../runtime/errors/index.js";
import {
  appendDerivedEvent,
  wrapStoreRead,
  wrapStoreWrite,
} from "../../storage/journal/index.js";
import { storeConnection } from "../../storage/transaction/index.js";
import type {
  ContainerRequest,
  ContainerResult,
  ProjectMetadataRequest,
  ProjectMetadataResult,
} from "../contract/index.js";
import {
  type InspectedRepository,
  RepositoryReadoption,
} from "../repository/index.js";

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
  listRecordedRepositories,
  readoptRenumberedVolumes,
} from "./readopt.js";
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
  /**
   * At the Node's start, before it resumes a Session: records the new device
   * of each repository, and the Session worktrees that moved with it, whose
   * volume a reboot renumbered, and answers the count of rows it moved.
   */
  readonly readoptRenumberedVolumes: Effect.Effect<number>;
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

/**
 * Proves each registered repository's renumbered volume, then records the
 * new devices under the store's lock. Answers the count of rows it moved.
 */
const readopt = Effect.fn("ProjectWorkspace.readopt")(function* (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) {
  const store = storeConnection(database);
  const { prove } = yield* RepositoryReadoption;
  const recorded = yield* wrapStoreRead(() => listRecordedRepositories(store));
  const proven = yield* Effect.forEach(recorded, prove);
  const readoptions = proven.flatMap(Option.toArray);
  if (readoptions.length === 0) return 0;
  const outcome = yield* wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
    readoptRenumberedVolumes({
      append: (event) => {
        appendDerivedEvent(database, event);
      },
      readoptions,
      recordedAt,
      store,
    }),
  );
  yield* Effect.forEach(outcome.refused, (refusal) =>
    Effect.logWarning("maia.node.repository_readopt_refused", refusal),
  );
  if (outcome.moved > 0)
    yield* Effect.logInfo("maia.node.repositories_readopted", {
      moved: outcome.moved,
    });
  return outcome.moved;
});

const makeReadoptDatabaseOperation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<ProjectWorkspaceDatabaseOperations, "readoptRenumberedVolumes"> => ({
  // A failed re-adoption leaves every record unchanged, and checks refuse as before.
  readoptRenumberedVolumes: Effect.result(readopt(database, semaphore)).pipe(
    Effect.flatMap((result) =>
      result._tag === "Success"
        ? Effect.succeed(result.success)
        : Effect.as(
            Effect.logWarning("maia.node.repository_readopt_failed", {
              code: result.failure.code,
              message: result.failure.message,
            }),
            0,
          ),
    ),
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
  ...makeReadoptDatabaseOperation(database, semaphore),
  ...makeProjectContextDatabaseOperations(database, semaphore),
  ...makeProjectMutationDatabaseOperations(database, semaphore),
  ...makeProjectReadDatabaseOperations(database),
});
