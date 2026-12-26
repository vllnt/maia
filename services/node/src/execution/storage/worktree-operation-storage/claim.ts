import type { ExecutionWorktreeOperation } from "@maiaos/protocol/execution-candidate";

import { makeNodeRuntimeError } from "../../../runtime/errors/index.js";
import {
  advanceSignedSqliteInteger,
  appendFollowUpEventWithMutation,
} from "../../../storage/journal/index.js";

import {
  readExecutionWorktreeLaunch,
  readExecutionWorktreeOperation,
  readWorkspaceAggregateRevision,
} from "./queries.js";
import {
  type ExecutionWorktreeClaim,
  WORKSPACE_AGGREGATE,
  type WorktreeOperationDatabase,
} from "./records.js";

export const updateWorkspaceRevision = (input: {
  readonly database: WorktreeOperationDatabase;
  readonly nextRevision: bigint;
  readonly previousRevision: bigint;
  readonly recordedAt: string;
  readonly workspaceId: string;
}): void => {
  const result = input.database
    .prepare(
      `UPDATE workspaces SET revision = ?, updated_at = ?
       WHERE workspace_id = ? AND revision = ?`,
    )
    .run(
      input.nextRevision,
      input.recordedAt,
      input.workspaceId,
      input.previousRevision,
    );
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree Workspace changed before its lifecycle transition.",
      true,
    );
  }
};

export type WorktreeTransition = {
  readonly current: ExecutionWorktreeOperation;
  readonly database: WorktreeOperationDatabase;
  readonly eventType: string;
  readonly mutate: (nextWorkspaceRevision: bigint) => void;
  readonly recordedAt: string;
};

const worktreeTransitionMutation = (
  input: WorktreeTransition,
  previousRevision: bigint,
  nextRevision: bigint,
): void => {
  input.mutate(nextRevision);
  updateWorkspaceRevision({
    database: input.database,
    nextRevision,
    previousRevision,
    recordedAt: input.recordedAt,
    workspaceId: input.current.workspaceId,
  });
};

export const transitionWorktreeOperation = (
  input: WorktreeTransition,
): void => {
  const previousRevision = readWorkspaceAggregateRevision(
    input.database,
    input.current.workspaceId,
  );
  const nextRevision = advanceSignedSqliteInteger(previousRevision);
  appendFollowUpEventWithMutation({
    database: input.database,
    event: {
      aggregateId: input.current.workspaceId,
      aggregateType: WORKSPACE_AGGREGATE,
      commandId: input.current.commandId,
      eventPayloadJson: JSON.stringify({ operationId: input.current.id }),
      eventType: input.eventType,
      expectedRevision: previousRevision,
    },
    mutate: () => {
      worktreeTransitionMutation(input, previousRevision, nextRevision);
    },
    recordedAt: input.recordedAt,
  });
};

const markOperationDispatching = (
  database: WorktreeOperationDatabase,
  operationId: string,
  recordedAt: string,
): void => {
  const result = database
    .prepare(
      `UPDATE execution_worktree_operations
       SET state = 'dispatching', revision = revision + 1, updated_at = ?
       WHERE operation_id = ? AND state = 'prepared'`,
    )
    .run(recordedAt, operationId);
  if (result.changes !== 1) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The worktree operation was already claimed.",
      true,
    );
  }
};

const claimedWorktree = (
  database: WorktreeOperationDatabase,
  operationId: string,
): ExecutionWorktreeClaim => ({
  kind: "claimed",
  launch: readExecutionWorktreeLaunch(database, operationId),
});

export const claimPreparedExecutionWorktreeOperation = (
  database: WorktreeOperationDatabase,
  operationId: string,
  recordedAt: string,
): ExecutionWorktreeClaim => {
  const current = readExecutionWorktreeOperation(database, operationId);
  if (current.state !== "prepared") {
    return { kind: "not-dispatchable", operation: current };
  }
  const mutate = (): void => {
    markOperationDispatching(database, operationId, recordedAt);
  };
  transitionWorktreeOperation({
    current,
    database,
    eventType: `execution.worktree.${current.kind}.dispatching`,
    mutate,
    recordedAt,
  });
  return claimedWorktree(database, operationId);
};
