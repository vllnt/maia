import type { DatabaseSync } from "node:sqlite";

import type { CommandReceipt } from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../command-receipt/storage/codec.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import {
  applyCodexIntegrationAuthorization,
  type AuthorizationProjection,
  beginCodexIntegrationRevocation,
  createCodexIntegrationPlan,
  readCodexPlan,
  settleCodexIntegrationRevocation,
  showCodexIntegrationAuthorization,
} from "../runtime/process/resource/integration-authorization/index.js";

import {
  commitCommandInCurrentTransaction,
  getPersistedCommand,
  type PersistedCommandResult,
} from "./journal.js";
import type { NodeDatabaseResource } from "./node-database.js";

type IntegrationAuthorizationOperations = Pick<
  NodeDatabaseResource,
  | "applyCodexIntegrationAuthorization"
  | "beginCodexIntegrationRevocation"
  | "createCodexIntegrationPlan"
  | "readCodexIntegrationPlan"
  | "settleCodexIntegrationRevocation"
  | "showCodexIntegrationAuthorization"
>;

const withIntegrationStorage = <TValue>(
  semaphore: Semaphore.Semaphore,
  message: string,
  operation: (recordedAt: string) => TValue,
): Effect.Effect<TValue, NodeRuntimeError> =>
  semaphore.withPermit(
    Effect.gen(function* () {
      const recordedAt = DateTime.formatIso(yield* DateTime.now);
      return yield* Effect.try({
        catch: (error) => asNodeRuntimeError(error, "storage_failed", message),
        try: () => operation(recordedAt),
      });
    }),
  );

const integrationReceiptAuthorization = (
  authorization: AuthorizationProjection,
) => ({
  adapterVersion: authorization.adapterVersion,
  executableSha256: authorization.executableSha256,
  ownerKinds: authorization.ownerKinds,
  planDigest: authorization.planDigest,
  planId: authorization.planId,
  revision: authorization.revision,
  sandboxPolicyRevision: authorization.sandboxPolicyRevision,
  state: authorization.state,
  vouchPolicyRevision: authorization.vouchPolicyRevision,
});

type IntegrationReceiptInput = {
  readonly authorization: AuthorizationProjection;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly eventType:
    "integration.authorization.applied" | "integration.authorization.revoking";
  readonly method: "integration.apply.codex" | "integration.remove.codex";
  readonly outcome: "applied" | "revocation_started";
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const integrationPersistedCommand = (
  input: IntegrationReceiptInput,
  payloadJson: string,
) => ({
  actorId: "actor_local_user",
  aggregateId: "codex",
  aggregateType: "integration-authorization",
  commandId: input.commandId,
  eventPayloadJson: payloadJson,
  eventType: input.eventType,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: payloadJson,
  targetId: "codex",
  targetType: "integration-authorization",
});

const commitIntegrationReceipt = (
  input: IntegrationReceiptInput,
): PersistedCommandResult => {
  const payloadJson = JSON.stringify({
    authorization: integrationReceiptAuthorization(input.authorization),
    outcome: input.outcome,
  });
  return commitCommandInCurrentTransaction(
    input.database,
    integrationPersistedCommand(input, payloadJson),
    input.recordedAt,
  );
};

const requireIntegrationReceipt = (
  database: DatabaseSync,
  commandId: string,
  committed: PersistedCommandResult | undefined,
): CommandReceipt => {
  const persisted = committed ?? getPersistedCommand(database, commandId);
  if (persisted === undefined) {
    throw makeNodeRuntimeError(
      "storage_corrupt",
      "The integration authorization receipt was not persisted.",
    );
  }
  return commandReceiptFromPersisted(commandId, persisted);
};

type IntegrationMutationResult = {
  readonly authorization: AuthorizationProjection;
  readonly recordedAt: string;
};
type ApplyIntegrationInput = Parameters<
  NodeDatabaseResource["applyCodexIntegrationAuthorization"]
>[0];
type RevokeIntegrationInput = Parameters<
  NodeDatabaseResource["beginCodexIntegrationRevocation"]
>[0];

const commitAppliedReceipt = (
  database: DatabaseSync,
  input: ApplyIntegrationInput,
  created: IntegrationMutationResult,
) =>
  commitIntegrationReceipt({
    authorization: created.authorization,
    commandId: input.commandId,
    database,
    eventType: "integration.authorization.applied",
    method: "integration.apply.codex",
    outcome: "applied",
    recordedAt: created.recordedAt,
    requestDigest: input.requestDigest,
  });

const applyStoredCodexAuthorization = (
  database: DatabaseSync,
  input: ApplyIntegrationInput,
  recordedAt: string,
) => {
  let committed: PersistedCommandResult | undefined;
  const result = applyCodexIntegrationAuthorization(database, {
    ...input,
    onNewResult: (created) => {
      input.verifyTargetIdentity();
      committed = commitAppliedReceipt(database, input, created);
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    receipt: requireIntegrationReceipt(database, input.commandId, committed),
    recordedAt: result.recordedAt,
  };
};

const commitRevokingReceipt = (
  database: DatabaseSync,
  input: RevokeIntegrationInput,
  created: IntegrationMutationResult,
) =>
  commitIntegrationReceipt({
    authorization: created.authorization,
    commandId: input.commandId,
    database,
    eventType: "integration.authorization.revoking",
    method: "integration.remove.codex",
    outcome: "revocation_started",
    recordedAt: created.recordedAt,
    requestDigest: input.requestDigest,
  });

const beginStoredCodexRevocation = (
  database: DatabaseSync,
  input: RevokeIntegrationInput,
  recordedAt: string,
) => {
  let committed: PersistedCommandResult | undefined;
  const result = beginCodexIntegrationRevocation(database, {
    ...input,
    onNewResult: (created) => {
      committed = commitRevokingReceipt(database, input, created);
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    invalidatedIssuedPermits: result.invalidatedIssuedPermits,
    receipt: requireIntegrationReceipt(database, input.commandId, committed),
    recordedAt: result.recordedAt,
  };
};

const settleStoredCodexRevocation = (
  database: DatabaseSync,
  input: Parameters<
    NodeDatabaseResource["settleCodexIntegrationRevocation"]
  >[0],
  recordedAt: string,
) => {
  const result = settleCodexIntegrationRevocation(database, {
    ...input,
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    recordedAt: result.recordedAt,
    remainingUnsettledPermits: result.remainingUnsettledPermits,
  };
};

const makeIntegrationMutationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  IntegrationAuthorizationOperations,
  "applyCodexIntegrationAuthorization" | "beginCodexIntegrationRevocation"
> => ({
  applyCodexIntegrationAuthorization: (input) =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration authorization could not be applied.",
      (recordedAt) =>
        applyStoredCodexAuthorization(database, input, recordedAt),
    ),
  beginCodexIntegrationRevocation: (input) =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration authorization revocation could not begin.",
      (recordedAt) => beginStoredCodexRevocation(database, input, recordedAt),
    ),
});

const makeIntegrationPlanOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  IntegrationAuthorizationOperations,
  "createCodexIntegrationPlan" | "readCodexIntegrationPlan"
> => ({
  createCodexIntegrationPlan: (input) =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration plan could not be persisted.",
      (recordedAt) =>
        createCodexIntegrationPlan(database, { ...input, recordedAt }).plan,
    ),
  readCodexIntegrationPlan: (planId) =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration plan could not be read.",
      () => readCodexPlan(database, planId),
    ),
});

const makeIntegrationStatusOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  IntegrationAuthorizationOperations,
  "settleCodexIntegrationRevocation" | "showCodexIntegrationAuthorization"
> => ({
  settleCodexIntegrationRevocation: (input) =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration authorization revocation could not be settled.",
      (recordedAt) => settleStoredCodexRevocation(database, input, recordedAt),
    ),
  showCodexIntegrationAuthorization: () =>
    withIntegrationStorage(
      semaphore,
      "The Codex integration authorization could not be read.",
      () => showCodexIntegrationAuthorization(database),
    ),
});

export const makeIntegrationAuthorizationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): IntegrationAuthorizationOperations => ({
  ...makeIntegrationMutationOperations(database, semaphore),
  ...makeIntegrationPlanOperations(database, semaphore),
  ...makeIntegrationStatusOperations(database, semaphore),
});
