import type { DatabaseSync } from "node:sqlite";

import type {
  ExecutionCatalogGetResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionShowResult,
} from "@maiaos/protocol";
import type {
  ExecutionCommandOperation,
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
  ExecutionFileReadOperation,
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointOperation,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeOperation,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";
import { DateTime, Effect, type Semaphore } from "effect";

import {
  asNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import { wrapStoreRead, wrapStoreWrite } from "../../storage/journal/index.js";

import {
  claimPreparedExecutionFileRead,
  type ExecutionFileReadClaim,
  type ExecutionFileReadSettlement,
  prepareExecutionFileRead,
  reconcileRunningExecutionFileReads,
  settleExecutionFileRead,
} from "./placement-database-operations/index.js";
import {
  type ExecutionInstanceLaunchIdentity,
  readExecutionInstanceLaunchIdentity,
  readWorkspaceFolderBindIdentity,
  type WorkspaceFolderBindIdentity,
} from "./placement-database-operations/index.js";
import {
  claimPreparedExecutionCommand,
  type ExecutionCommandClaim,
  type ExecutionCommandSettlement,
  prepareExecutionCommand,
  reconcileRunningExecutionCommands,
  settleExecutionCommand,
} from "./placement-database-operations/index.js";
import {
  configureWorkspaceExecution,
  readExecutionCatalog,
  showWorkspaceExecution,
} from "./storage.js";
import {
  claimPreparedExecutionWorktreeCheckpoint,
  type ExecutionWorktreeCheckpointClaim,
  type ExecutionWorktreeCheckpointSettlement,
  prepareExecutionWorktreeCheckpoint,
  readExecutionWorktreeCheckpointOperation,
  reconcileRunningExecutionWorktreeCheckpoints,
  settleExecutionWorktreeCheckpoint,
  showExecutionWorktreeCheckpoint,
} from "./worktree-checkpoint-storage.js";
import {
  type ExecutionWorktreeObservation,
  type ExecutionWorktreeStoredIdentity,
  type ImportedWorktreeIdentity,
  readExecutionWorktreeIdentity,
  recordExecutionWorktreeObservation,
} from "./worktree-observation-storage.js";
import {
  claimPreparedExecutionWorktreeOperation,
  type ExecutionWorktreeClaim,
  type ExecutionWorktreeLaunch,
  type ExecutionWorktreeSettlement,
  planExecutionWorktreeRemove,
  prepareExecutionWorktreeCreate,
  prepareExecutionWorktreeImport,
  prepareExecutionWorktreeRemove,
  readExecutionWorktreeLaunch,
  readExecutionWorktreeOperation,
  reconcileDispatchingExecutionWorktrees,
  reconcileExecutionWorktreeOperation,
  settleExecutionWorktreeOperation,
  showExecutionWorktreeStatus,
} from "./worktree-operation-storage.js";

export type ExecutionDatabaseOperations = {
  readonly claimPreparedExecutionCommand: (
    operationId: string,
  ) => Effect.Effect<ExecutionCommandClaim, NodeRuntimeError>;
  readonly claimPreparedExecutionFileRead: (
    operationId: string,
  ) => Effect.Effect<ExecutionFileReadClaim, NodeRuntimeError>;
  readonly claimPreparedExecutionWorktreeCheckpoint: (
    operationId: string,
  ) => Effect.Effect<ExecutionWorktreeCheckpointClaim, NodeRuntimeError>;
  readonly claimPreparedExecutionWorktreeOperation: (
    operationId: string,
  ) => Effect.Effect<ExecutionWorktreeClaim, NodeRuntimeError>;
  readonly configureWorkspaceExecution: (input: {
    readonly actorId: string;
    readonly parameters: WorkspaceExecutionConfigureParameters;
    readonly requestDigest: string;
    readonly verifyAuthority: Effect.Effect<void, NodeRuntimeError>;
  }) => Effect.Effect<WorkspaceExecutionConfigureResult, NodeRuntimeError>;
  readonly planExecutionWorktreeRemove: (
    workspaceId: string,
  ) => Effect.Effect<ExecutionWorktreeRemovePlanResult, NodeRuntimeError>;
  readonly prepareExecutionCommand: (input: {
    readonly parameters: ExecutionCommandRunParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ExecutionCommandRunResult, NodeRuntimeError>;
  readonly prepareExecutionFileRead: (input: {
    readonly parameters: ExecutionFileReadParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ExecutionFileReadResult, NodeRuntimeError>;
  readonly prepareExecutionWorktreeCheckpoint: (input: {
    readonly parameters: ExecutionWorktreeCheckpointCreateParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<
    ExecutionWorktreeCheckpointCreateResult,
    NodeRuntimeError
  >;
  readonly prepareExecutionWorktreeCreate: (input: {
    /** Who the receipt names; the operator when absent. */
    readonly actorId?: string;
    readonly parameters: ExecutionWorktreeCreateParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ExecutionWorktreeCreateResult, NodeRuntimeError>;
  readonly prepareExecutionWorktreeImport: (input: {
    readonly identity: ImportedWorktreeIdentity;
    readonly parameters: ExecutionWorktreeImportParameters;
    readonly requestDigest: string;
  }) => Effect.Effect<ExecutionWorktreeImportResult, NodeRuntimeError>;
  readonly prepareExecutionWorktreeRemove: (input: {
    readonly parameters: ExecutionWorktreeRemoveApplyParameters;
    readonly requestDigest: string;
    readonly unreferencedOnly?: boolean;
  }) => Effect.Effect<ExecutionWorktreeRemoveApplyResult, NodeRuntimeError>;
  readonly readExecutionCatalog: () => Effect.Effect<
    ExecutionCatalogGetResult,
    NodeRuntimeError
  >;
  readonly readExecutionInstanceLaunchIdentity: (
    instanceId: string,
  ) => Effect.Effect<ExecutionInstanceLaunchIdentity, NodeRuntimeError>;
  readonly readExecutionWorktreeCheckpointOperation: (
    operationId: string,
  ) => Effect.Effect<ExecutionWorktreeCheckpointOperation, NodeRuntimeError>;
  readonly readExecutionWorktreeIdentity: (
    workspaceId: string,
  ) => Effect.Effect<ExecutionWorktreeStoredIdentity, NodeRuntimeError>;
  readonly readExecutionWorktreeLaunch: (
    operationId: string,
  ) => Effect.Effect<ExecutionWorktreeLaunch, NodeRuntimeError>;
  readonly readExecutionWorktreeOperation: (
    operationId: string,
  ) => Effect.Effect<ExecutionWorktreeOperation, NodeRuntimeError>;
  readonly readWorkspaceFolderBindIdentity: (
    workspaceId: string,
  ) => Effect.Effect<WorkspaceFolderBindIdentity, NodeRuntimeError>;
  readonly reconcileExecutionWorktreeOperation: (input: {
    /** Who the receipt names; the operator when absent. */
    readonly actorId?: string;
    readonly parameters: ExecutionWorktreeReconcileParameters;
    readonly requestDigest: string;
    readonly settlement?: Extract<
      ExecutionWorktreeSettlement,
      { readonly state: "failed" | "succeeded" }
    >;
  }) => Effect.Effect<ExecutionWorktreeReconcileResult, NodeRuntimeError>;
  readonly recordExecutionWorktreeObservation: (
    workspaceId: string,
    observation: ExecutionWorktreeObservation,
  ) => Effect.Effect<ExecutionWorktreeStoredIdentity, NodeRuntimeError>;
  readonly settleExecutionCommand: (
    operationId: string,
    settlement: ExecutionCommandSettlement,
  ) => Effect.Effect<ExecutionCommandOperation, NodeRuntimeError>;
  readonly settleExecutionFileRead: (
    operationId: string,
    settlement: ExecutionFileReadSettlement,
  ) => Effect.Effect<ExecutionFileReadOperation, NodeRuntimeError>;
  readonly settleExecutionWorktreeCheckpoint: (
    operationId: string,
    settlement: ExecutionWorktreeCheckpointSettlement,
  ) => Effect.Effect<ExecutionWorktreeCheckpointOperation, NodeRuntimeError>;
  readonly settleExecutionWorktreeOperation: (
    operationId: string,
    settlement: ExecutionWorktreeSettlement,
  ) => Effect.Effect<ExecutionWorktreeOperation, NodeRuntimeError>;
  readonly showExecutionWorktreeCheckpoint: (
    checkpointId: string,
  ) => Effect.Effect<ExecutionWorktreeCheckpointShowResult, NodeRuntimeError>;
  readonly showExecutionWorktreeStatus: (
    workspaceId: string,
  ) => Effect.Effect<ExecutionWorktreeStatusResult, NodeRuntimeError>;
  readonly showWorkspaceExecution: (
    workspaceId: string,
  ) => Effect.Effect<WorkspaceExecutionShowResult, NodeRuntimeError>;
};

const makeExecutionReads = (database: DatabaseSync) => ({
  planExecutionWorktreeRemove: (workspaceId: string) =>
    wrapStoreRead(() => planExecutionWorktreeRemove(database, workspaceId)),
  readExecutionCatalog: () =>
    wrapStoreRead(() => readExecutionCatalog(database)),
  readExecutionInstanceLaunchIdentity: (instanceId: string) =>
    wrapStoreRead(() =>
      readExecutionInstanceLaunchIdentity(database, instanceId),
    ),
  readExecutionWorktreeCheckpointOperation: (operationId: string) =>
    wrapStoreRead(() =>
      readExecutionWorktreeCheckpointOperation(database, operationId),
    ),
  readExecutionWorktreeIdentity: (workspaceId: string) =>
    wrapStoreRead(() => readExecutionWorktreeIdentity(database, workspaceId)),
  readExecutionWorktreeLaunch: (operationId: string) =>
    wrapStoreRead(() => readExecutionWorktreeLaunch(database, operationId)),
  readExecutionWorktreeOperation: (operationId: string) =>
    wrapStoreRead(() => readExecutionWorktreeOperation(database, operationId)),
  readWorkspaceFolderBindIdentity: (workspaceId: string) =>
    wrapStoreRead(() => readWorkspaceFolderBindIdentity(database, workspaceId)),
  showExecutionWorktreeCheckpoint: (checkpointId: string) =>
    wrapStoreRead(() =>
      showExecutionWorktreeCheckpoint(database, checkpointId),
    ),
  showExecutionWorktreeStatus: (workspaceId: string) =>
    wrapStoreRead(() => showExecutionWorktreeStatus(database, workspaceId)),
  showWorkspaceExecution: (workspaceId: string) =>
    wrapStoreRead(() => showWorkspaceExecution(database, workspaceId)),
});

const settleCommandWrite = (input: {
  readonly database: DatabaseSync;
  readonly operationId: string;
  readonly semaphore: Semaphore.Semaphore;
  readonly settlement: ExecutionCommandSettlement;
}) =>
  wrapStoreWrite(input.semaphore, Effect.void, (recordedAt) =>
    settleExecutionCommand(input.database, { ...input, recordedAt }),
  );

const makeExecutionFileWrites = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  claimPreparedExecutionFileRead: (operationId: string) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      claimPreparedExecutionFileRead(database, operationId, recordedAt),
    ),
  prepareExecutionFileRead: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionFileRead"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionFileRead(database, { ...input, recordedAt }),
    ),
  settleExecutionFileRead: (
    operationId: string,
    settlement: ExecutionFileReadSettlement,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      settleExecutionFileRead(database, {
        operationId,
        recordedAt,
        settlement,
      }),
    ),
});

const makeExecutionWorktreeClaims = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  claimPreparedExecutionWorktreeCheckpoint: (operationId: string) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      claimPreparedExecutionWorktreeCheckpoint(
        database,
        operationId,
        recordedAt,
      ),
    ),
  claimPreparedExecutionWorktreeOperation: (operationId: string) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      claimPreparedExecutionWorktreeOperation(
        database,
        operationId,
        recordedAt,
      ),
    ),
});

const makeExecutionWorktreeCheckpointPreparation = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  prepareExecutionWorktreeCheckpoint: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionWorktreeCheckpoint"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionWorktreeCheckpoint(database, { ...input, recordedAt }),
    ),
});

const makeExecutionWorktreePreparations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  prepareExecutionWorktreeCreate: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionWorktreeCreate"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionWorktreeCreate(database, { ...input, recordedAt }),
    ),
  prepareExecutionWorktreeImport: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionWorktreeImport"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionWorktreeImport(database, { ...input, recordedAt }),
    ),
  prepareExecutionWorktreeRemove: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionWorktreeRemove"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionWorktreeRemove(database, { ...input, recordedAt }),
    ),
});

const makeExecutionWorktreeObservations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  reconcileExecutionWorktreeOperation: (
    input: Parameters<
      ExecutionDatabaseOperations["reconcileExecutionWorktreeOperation"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      reconcileExecutionWorktreeOperation(database, {
        ...input,
        recordedAt,
      }),
    ),
  recordExecutionWorktreeObservation: (
    workspaceId: string,
    observation: ExecutionWorktreeObservation,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      recordExecutionWorktreeObservation({
        database,
        observation,
        recordedAt,
        workspaceId,
      }),
    ),
});

const makeExecutionWorktreeSettlements = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  settleExecutionWorktreeCheckpoint: (
    operationId: string,
    settlement: ExecutionWorktreeCheckpointSettlement,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      settleExecutionWorktreeCheckpoint(database, {
        operationId,
        recordedAt,
        settlement,
      }),
    ),
  settleExecutionWorktreeOperation: (
    operationId: string,
    settlement: ExecutionWorktreeSettlement,
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      settleExecutionWorktreeOperation(database, {
        operationId,
        recordedAt,
        settlement,
      }),
    ),
});

const makeExecutionWrites = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
) => ({
  claimPreparedExecutionCommand: (operationId: string) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      claimPreparedExecutionCommand(database, operationId, recordedAt),
    ),
  configureWorkspaceExecution: (
    input: Parameters<
      ExecutionDatabaseOperations["configureWorkspaceExecution"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, input.verifyAuthority, (recordedAt) =>
      configureWorkspaceExecution(database, { ...input, recordedAt }),
    ),
  prepareExecutionCommand: (
    input: Parameters<
      ExecutionDatabaseOperations["prepareExecutionCommand"]
    >[0],
  ) =>
    wrapStoreWrite(semaphore, Effect.void, (recordedAt) =>
      prepareExecutionCommand(database, { ...input, recordedAt }),
    ),
  settleExecutionCommand: (
    operationId: string,
    settlement: ExecutionCommandSettlement,
  ) => settleCommandWrite({ database, operationId, semaphore, settlement }),
});

export const makeExecutionDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): ExecutionDatabaseOperations => ({
  ...makeExecutionReads(database),
  ...makeExecutionFileWrites(database, semaphore),
  ...makeExecutionWorktreeClaims(database, semaphore),
  ...makeExecutionWorktreeCheckpointPreparation(database, semaphore),
  ...makeExecutionWorktreePreparations(database, semaphore),
  ...makeExecutionWorktreeObservations(database, semaphore),
  ...makeExecutionWorktreeSettlements(database, semaphore),
  ...makeExecutionWrites(database, semaphore),
});

export const recoverExecutionCommandOperations = Effect.fn(
  "ExecutionDatabase.recoverCommands",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Execution command recovery failed.",
      ),
    try: () => reconcileRunningExecutionCommands(database, recordedAt),
  });
});

export const recoverExecutionFileReadOperations = Effect.fn(
  "ExecutionDatabase.recoverFileReads",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Execution file read recovery failed.",
      ),
    try: () => reconcileRunningExecutionFileReads(database, recordedAt),
  });
});

export const recoverExecutionWorktreeOperations = Effect.fn(
  "ExecutionDatabase.recoverWorktrees",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Execution worktree recovery failed.",
      ),
    try: () => reconcileDispatchingExecutionWorktrees(database, recordedAt),
  });
});

export const recoverExecutionWorktreeCheckpoints = Effect.fn(
  "ExecutionDatabase.recoverWorktreeCheckpoints",
)(function* (database: DatabaseSync): Effect.fn.Return<void, NodeRuntimeError> {
  const recordedAt = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "storage_failed",
        "Execution worktree checkpoint recovery failed.",
      ),
    try: () =>
      reconcileRunningExecutionWorktreeCheckpoints(database, recordedAt),
  });
});
