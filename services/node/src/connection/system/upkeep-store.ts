import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type {
  ConnectionExecutor,
  ConnectionUpkeepConfirmParameters,
} from "@maiaos/protocol";

import { makeNodeRuntimeError } from "../../runtime/errors/index.js";
import {
  readUpdatePolicy,
  setUpdatePolicy,
  type UpdatePolicyState,
} from "../../runtime/process/resource/integration-authorization/index.js";
import {
  commitCommandInCurrentTransaction,
  findPersistedCommand,
  type PersistedCommandResult,
} from "../../storage/journal/index.js";

import { integrationOf } from "./availability/index.js";

const METHOD = "connection.upkeep.confirm";
const AGGREGATE_TYPE = "integration-authorization";

type Change = Pick<
  ConnectionUpkeepConfirmParameters,
  "commandId" | "executor" | "policy"
>;

const sha256 = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

/** The update policy of the executor's active authorization, if it has one. */
export const readUpkeepState = (
  database: DatabaseSync,
  executor: ConnectionExecutor,
): undefined | UpdatePolicyState =>
  readUpdatePolicy(database, integrationOf(executor));

/**
 * What a confirmation must find again: the actor, command, executor and
 * policy, and the authorization and policy revision the person previewed.
 * Any change since, another confirmation included, refuses it.
 */
export const upkeepDigest = (
  actorId: string,
  change: Change,
  state: UpdatePolicyState,
): string =>
  `sha256:${sha256([
    METHOD,
    actorId,
    change.commandId,
    change.executor,
    change.policy,
    state.authorizationRevision,
    state.policyRevision,
    state.policy,
  ])}`;

const identityOf = (
  actorId: string,
  parameters: ConnectionUpkeepConfirmParameters,
) => ({
  actorId,
  commandId: parameters.commandId,
  method: METHOD,
  requestDigest: sha256([
    "maia.connection/upkeep/v1",
    actorId,
    parameters.commandId,
    parameters.executor,
    parameters.policy,
    parameters.inputDigest,
  ]),
});

/** The receipt a command id already holds, so a retry commits nothing new. */
export const replayUpkeep = (
  database: DatabaseSync,
  actorId: string,
  parameters: ConnectionUpkeepConfirmParameters,
): PersistedCommandResult | undefined =>
  findPersistedCommand(database, identityOf(actorId, parameters));

const changedSincePreview = () =>
  makeNodeRuntimeError(
    "storage_conflict",
    "The update policy or its approval changed since the preview; preview again.",
  );

export type UpkeepCommit = {
  readonly actorId: string;
  readonly parameters: ConnectionUpkeepConfirmParameters;
  readonly recordedAt: string;
};

/** Finds the previewed revisions still current, sets the policy, and returns what the receipt records. */
const applyPolicy = (
  database: DatabaseSync,
  { actorId, parameters }: UpkeepCommit,
): string => {
  const integration = integrationOf(parameters.executor);
  const before = readUpdatePolicy(database, integration);
  if (
    before === undefined ||
    upkeepDigest(actorId, parameters, before) !== parameters.inputDigest
  )
    throw changedSincePreview();
  const after = setUpdatePolicy(database, {
    authorizationRevision: before.authorizationRevision,
    expectedPolicyRevision: before.policyRevision,
    integration,
    policy: parameters.policy,
  });
  return JSON.stringify({
    authorizationRevision: after.authorizationRevision,
    executor: parameters.executor,
    inputDigest: parameters.inputDigest,
    policy: after.policy,
    policyRevision: after.policyRevision,
    previousPolicy: before.policy,
  });
};

/**
 * Sets the policy and records the receipt in one transaction. The receipt
 * names the authenticated actor.
 */
export const commitUpkeep = (
  database: DatabaseSync,
  commit: UpkeepCommit,
): PersistedCommandResult => {
  const { actorId, parameters, recordedAt } = commit;
  const integration = integrationOf(parameters.executor);
  database.exec("BEGIN IMMEDIATE");
  try {
    const payload = applyPolicy(database, commit);
    const persisted = commitCommandInCurrentTransaction(
      database,
      {
        ...identityOf(actorId, parameters),
        aggregateId: integration,
        aggregateType: AGGREGATE_TYPE,
        eventPayloadJson: payload,
        eventType: "integration.authorization.update-policy.set",
        resultJson: payload,
        targetId: integration,
        targetType: AGGREGATE_TYPE,
      },
      recordedAt,
    );
    database.exec("COMMIT");
    return persisted;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
};
