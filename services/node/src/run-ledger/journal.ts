import type { DatabaseSync } from "node:sqlite";

import {
  runLedgerCreateResultSchema,
  runLedgerTaskDispatchResultSchema,
  runLedgerTaskSettleResultSchema,
} from "@maiaos/protocol";
import { Predicate, Schema } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/index.js";
import { makeNodeRuntimeError } from "../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommand,
  type PersistedCommandResult,
} from "../storage/journal/index.js";

import type {
  RunLedgerCommandIdentity,
  RunLedgerMutationRequest,
  RunLedgerResult,
} from "./contract.js";
import type { LedgerRecords, TaskRow } from "./records.js";

export type RunLedgerMutationContext = {
  readonly database: DatabaseSync;
  readonly identity: RunLedgerCommandIdentity;
  readonly now: string;
};

/** Identifiers the Effect layer drew for a new Run or dispatch. */
export type RunLedgerIdentifiers = {
  readonly dispatchId: string;
  readonly runId: string;
  readonly taskIds: readonly string[];
};

const decodeJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Unknown),
);

const inImmediateTransaction = <TValue>(
  database: DatabaseSync,
  body: () => TValue,
): TValue => {
  database.exec("BEGIN IMMEDIATE");
  try {
    const value = body();
    database.exec("COMMIT");
    return value;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};

const resultFromCommand = (
  request: RunLedgerMutationRequest,
  persisted: PersistedCommandResult,
): RunLedgerResult => {
  const commandId = request.parameters.commandId;
  if (persisted.method !== request.method)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The command identifier was already used for another request.",
    );
  const stored = decodeJson(persisted.resultJson);
  const result = {
    ...(Predicate.isObject(stored) ? stored : {}),
    commandId,
    delivery: persisted.duplicate ? "duplicate" : "new",
    method: request.method,
    receipt: commandReceiptFromPersisted(commandId, persisted),
  };
  switch (request.method) {
    case "run.ledger.create":
      return runLedgerCreateResultSchema.parse(result);
    case "run.ledger.task.dispatch":
      return runLedgerTaskDispatchResultSchema.parse(result);
    case "run.ledger.task.settle":
      return runLedgerTaskSettleResultSchema.parse(result);
  }
};

/**
 * One immediate transaction per command: the recorded answer to a command id
 * already used comes back unchanged, so a retry changes nothing; otherwise
 * `body` mutates and commits its receipt.
 */
export const transactCommand = (
  context: RunLedgerMutationContext,
  request: RunLedgerMutationRequest,
  body: () => RunLedgerResult,
): RunLedgerResult =>
  inImmediateTransaction(context.database, () => {
    const existing = findPersistedCommand(context.database, context.identity);
    return existing === undefined
      ? body()
      : resultFromCommand(request, existing);
  });

type JournalEntry = Pick<
  PersistedCommand,
  | "aggregateId"
  | "aggregateType"
  | "eventPayloadJson"
  | "eventType"
  | "resultJson"
> & { readonly request: RunLedgerMutationRequest };

/** Records the receipt and event inside the open transaction. */
export const commitLedgerCommand = (
  context: RunLedgerMutationContext,
  entry: JournalEntry,
): RunLedgerResult =>
  resultFromCommand(
    entry.request,
    commitCommandInCurrentTransaction(
      context.database,
      {
        ...context.identity,
        aggregateId: entry.aggregateId,
        aggregateType: entry.aggregateType,
        eventPayloadJson: entry.eventPayloadJson,
        eventType: entry.eventType,
        resultJson: entry.resultJson,
        targetId: entry.aggregateId,
        targetType: entry.aggregateType,
      },
      context.now,
    ),
  );

export const requireLedgerTask = (
  records: LedgerRecords,
  taskId: string,
): TaskRow => {
  const task = records.tasks.find((candidate) => candidate.taskId === taskId);
  if (task === undefined)
    throw makeNodeRuntimeError(
      "resource_not_found",
      "The Task is not part of that Run ledger.",
    );
  return task;
};

export const requireTaskRevision = (task: TaskRow, expected: string): void => {
  if (String(task.revision) !== expected)
    throw makeNodeRuntimeError(
      "storage_conflict",
      `The Task revision is ${String(task.revision)}, not ${expected}.`,
      true,
    );
};

/** Every dispatch and settlement advances the Task by one revision. */
export const advanceTask = (
  context: RunLedgerMutationContext,
  task: TaskRow,
): void => {
  const changed = context.database
    .prepare(
      `UPDATE run_ledger_tasks SET revision = revision + 1, updated_at = ?
       WHERE task_id = ? AND revision = ?`,
    )
    .run(context.now, task.taskId, task.revision);
  if (changed.changes !== 1)
    throw makeNodeRuntimeError(
      "storage_conflict",
      "The Task changed before the command was recorded.",
      true,
    );
};
