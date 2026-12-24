import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import type { PersistedCommandResult } from "../../storage/journal/index.js";

export const ORCHESTRATION_RUN_AGGREGATE_TYPE = "orchestration-run";

export const ORCHESTRATION_MAILBOX_AGGREGATE_TYPE = "orchestration-mailbox";

export const LOCAL_USER_ACTOR_ID = "actor_local_user";

export const id = (prefix: string): string =>
  `${prefix}_${randomUUID().replaceAll("-", "")}`;

export const requireLocalCoordinatorActor: (
  actorId: string,
) => asserts actorId is typeof LOCAL_USER_ACTOR_ID = (actorId) => {
  if (actorId !== LOCAL_USER_ACTOR_ID) {
    throw makeNodeRuntimeError(
      "authentication_failed",
      "Only the authenticated local Run coordinator may mutate orchestration state.",
    );
  }
};

export const statementWithBigInts = (
  database: DatabaseSync,
  sql: string,
): StatementSync => {
  const statement = database.prepare(sql);
  statement.setReadBigInts(true);
  return statement;
};

export type CommandPointer = {
  readonly deliveryId?: string;
  readonly runId: string;
};

export const readCommandPointer = (
  result: PersistedCommandResult,
): CommandPointer => {
  const value: unknown = JSON.parse(result.resultJson);
  if (
    typeof value !== "object" ||
    value === null ||
    !("runId" in value) ||
    typeof value.runId !== "string" ||
    ("deliveryId" in value && typeof value.deliveryId !== "string")
  ) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The persisted orchestration command pointer is invalid.",
    );
  }
  const pointer = value as Record<string, unknown>;
  return {
    ...(pointer.deliveryId === undefined
      ? {}
      : { deliveryId: pointer.deliveryId as string }),
    runId: pointer.runId as string,
  };
};

export type OrchestrationDatabase = DatabaseSync;
