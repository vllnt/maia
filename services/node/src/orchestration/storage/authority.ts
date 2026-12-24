import { Schema } from "effect";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { PersistedCommand } from "../../storage/journal/index.js";

import {
  type DispatchRow,
  readDispatchRow,
  readRunRow,
  type RunRow,
} from "./rows.js";
import {
  type CommandPointer,
  LOCAL_USER_ACTOR_ID,
  type OrchestrationDatabase,
  statementWithBigInts,
} from "./storage.js";

export const requireCoordinator = (
  database: OrchestrationDatabase,
  runId: string,
  coordinatorEpoch: number,
): RunRow => {
  const run = readRunRow(database, runId);
  if (
    run.coordinatorActorId !== LOCAL_USER_ACTOR_ID ||
    run.coordinatorEpoch !== BigInt(coordinatorEpoch)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Run coordinator epoch is no longer authoritative.",
      true,
    );
  }
  return run;
};

export const requireDispatchScope = (
  database: OrchestrationDatabase,
  scope: {
    readonly dispatchId: string;
    readonly expectedDispatchRevision: string;
    readonly expectedRunRevision: string;
    readonly run: RunRow;
  },
): DispatchRow => {
  const dispatch = readDispatchRow(database, scope.run.id);
  if (
    dispatch.id !== scope.dispatchId ||
    scope.run.revision !== BigInt(scope.expectedRunRevision) ||
    dispatch.revision !== BigInt(scope.expectedDispatchRevision)
  ) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Run or Dispatch revision changed before the mutation.",
      true,
    );
  }
  return dispatch;
};

export const updateAggregateRevision = (
  database: OrchestrationDatabase,
  update: {
    readonly aggregateId: string;
    readonly aggregateType: string;
    readonly revision: bigint;
  },
): void => {
  database
    .prepare(
      `INSERT INTO aggregate_revisions(aggregate_type, aggregate_id, revision)
       VALUES (?, ?, ?)
       ON CONFLICT(aggregate_type, aggregate_id)
       DO UPDATE SET revision = excluded.revision`,
    )
    .run(update.aggregateType, update.aggregateId, update.revision);
};

export const requireOneChange = (
  result: { readonly changes: bigint | number },
  message: string,
): void => {
  if (result.changes !== 1 && result.changes !== 1n) {
    throw makeNodeRuntimeError("storage_conflict", message, true);
  }
};

const terminalAuthorityRowSchema = Schema.Struct({
  code: Schema.String,
  platform: Schema.String,
  revision: Schema.BigInt,
  state: Schema.String,
  workspaceId: Schema.String,
  workspaceRevision: Schema.BigInt,
});

const decodeTerminalAuthorityRow = Schema.decodeUnknownSync(
  terminalAuthorityRowSchema,
);

const readTerminalAuthority = (
  database: OrchestrationDatabase,
  workspaceId: string,
  terminalId: string,
) => {
  const row = statementWithBigInts(
    database,
    `SELECT t.workspace_id AS workspaceId,
      t.workspace_revision AS workspaceRevision, t.platform,
      t.unavailability_code AS code, t.state, t.revision
     FROM terminals t JOIN workspaces w ON w.workspace_id = t.workspace_id
     WHERE t.terminal_id = ? AND t.workspace_id = ?
       AND w.state = 'ready' AND w.revision = t.workspace_revision
       AND NOT EXISTS (
         SELECT 1 FROM terminal_live_generations live
         WHERE live.terminal_id = t.terminal_id
       )`,
  ).get(terminalId, workspaceId);
  if (row === undefined) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The exact unavailable Terminal and Workspace identity is not authoritative.",
      true,
    );
  }
  return decodeTerminalAuthorityRow(row);
};

export const requireTerminalAuthority = (
  database: OrchestrationDatabase,
  workspaceId: string,
  terminalId: string,
) => {
  const terminal = readTerminalAuthority(database, workspaceId, terminalId);
  if (terminal.state !== "unavailable" || terminal.revision !== 1n) {
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Dispatch Terminal is not the unavailable candidate.",
      true,
    );
  }
  return terminal;
};

export const commandBase = (input: {
  readonly actorId: string;
  readonly aggregateId: string;
  readonly aggregateType: string;
  readonly commandId: string;
  readonly eventPayload: unknown;
  readonly eventType: string;
  readonly expectedRevision: bigint;
  readonly method: string;
  readonly pointer: CommandPointer;
  readonly requestDigest: string;
}): PersistedCommand => ({
  actorId: input.actorId,
  aggregateId: input.aggregateId,
  aggregateType: input.aggregateType,
  commandId: input.commandId,
  eventPayloadJson: JSON.stringify(input.eventPayload),
  eventType: input.eventType,
  expectedRevision: input.expectedRevision,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: JSON.stringify(input.pointer),
  targetId: input.aggregateId,
  targetType: input.aggregateType,
});
