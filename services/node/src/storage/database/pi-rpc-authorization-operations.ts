import type { DatabaseSync } from "node:sqlite";

import type { CommandReceipt } from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  applyPiRpcIntegrationAuthorization,
  beginPiRpcIntegrationRevocation,
  createPiRpcIntegrationPlan,
  dispatchPiRpcIntegrationPermit,
  issuePiRpcIntegrationPermit,
  type PiRpcAuthorizationProjection,
  type PiRpcIntegrationPlanRecord,
  type PiRpcIntegrationPlanTarget,
  type PiRpcOwnerKind,
  type PiRpcPermitProjection,
  type PiRpcPermitTerminalReason,
  type PiRpcPolicyRevisionSnapshot,
  readPiRpcIntegrationPlan,
  settlePiRpcIntegrationPermit,
  settlePiRpcIntegrationRevocation,
  showPiRpcIntegrationAuthorization,
  startPiRpcIntegrationPermit,
} from "../../harness/pi-rpc/authorization/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  commitCommandInCurrentTransaction,
  getPersistedCommand,
  type PersistedCommandResult,
} from "../journal/index.js";

type MutationResult = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
  readonly recordedAt: string;
};

type ApplyResult = MutationResult;
type RevokeResult = MutationResult & {
  readonly invalidatedIssuedPermits: number;
};

type PermitIdentity = {
  readonly authorizationRevision: string;
  readonly closureSha256: string;
  readonly entrySha256: string;
  readonly interpreterSha256: string;
  readonly policy: PiRpcPolicyRevisionSnapshot;
};

type PermitCommandResult = {
  readonly delivery: "duplicate" | "new";
  readonly permit: PiRpcPermitProjection;
  readonly recordedAt: string;
};

export type PiRpcAuthorizationDatabaseOperations = {
  readonly applyPiRpcIntegrationAuthorization: (input: {
    readonly commandId: string;
    readonly planId: string;
    readonly policy: PiRpcPolicyRevisionSnapshot;
    readonly requestDigest: string;
    readonly verifyArtifactIdentity: () => void;
  }) => Effect.Effect<ApplyResult, NodeRuntimeError>;
  readonly beginPiRpcIntegrationRevocation: (input: {
    readonly commandId: string;
    readonly requestDigest: string;
  }) => Effect.Effect<RevokeResult, NodeRuntimeError>;
  readonly createPiRpcIntegrationPlan: (input: {
    readonly commandId: string;
    readonly planId: string;
    readonly requestDigest: string;
    readonly target: PiRpcIntegrationPlanTarget;
  }) => Effect.Effect<PiRpcIntegrationPlanRecord, NodeRuntimeError>;
  readonly dispatchPiRpcIntegrationPermit: (input: {
    readonly commandId: string;
    readonly permitId: string;
    readonly requestDigest: string;
  }) => Effect.Effect<PermitCommandResult, NodeRuntimeError>;
  readonly issuePiRpcIntegrationPermit: (
    input: PermitIdentity & {
      readonly commandId: string;
      readonly fenceId: string;
      readonly ownerKind: PiRpcOwnerKind;
      readonly permitId: string;
      readonly requestDigest: string;
      readonly runtimeSessionId: string;
      readonly scopeCommandId: string;
    },
  ) => Effect.Effect<PermitCommandResult, NodeRuntimeError>;
  readonly readPiRpcIntegrationPlan: (
    planId: string,
  ) => Effect.Effect<PiRpcIntegrationPlanRecord | undefined, NodeRuntimeError>;
  readonly settlePiRpcIntegrationPermit: (input: {
    readonly commandId: string;
    readonly permitId: string;
    readonly reason: PiRpcPermitTerminalReason;
    readonly requestDigest: string;
  }) => Effect.Effect<PermitCommandResult, NodeRuntimeError>;
  readonly settlePiRpcIntegrationRevocation: (input: {
    readonly commandId: string;
    readonly outcome: "cleanup_unknown" | "revoked";
    readonly requestDigest: string;
  }) => Effect.Effect<
    {
      readonly authorization: PiRpcAuthorizationProjection;
      readonly delivery: "duplicate" | "new";
      readonly recordedAt: string;
      readonly remainingUnsettledPermits: number;
    },
    NodeRuntimeError
  >;
  readonly showPiRpcIntegrationAuthorization: () => Effect.Effect<
    | undefined
    | {
        readonly activeUnsettledPermits: number;
        readonly authorization: PiRpcAuthorizationProjection;
        readonly revokingUnsettledPermits: number;
      },
    NodeRuntimeError
  >;
  readonly startPiRpcIntegrationPermit: (
    input: PermitIdentity & {
      readonly commandId: string;
      readonly permitId: string;
      readonly processTreeId: string;
      readonly requestDigest: string;
    },
  ) => Effect.Effect<PermitCommandResult, NodeRuntimeError>;
};

const withStorage = <TValue>(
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

const receiptPayload = (
  authorization: PiRpcAuthorizationProjection,
  outcome: "applied" | "revocation_started",
) =>
  JSON.stringify({
    authorization: {
      adapterVersion: authorization.adapterVersion,
      artifact: {
        closureSha256: authorization.artifact.closureSha256,
        entrySha256: authorization.artifact.entrySha256,
        interpreterSha256: authorization.artifact.interpreterSha256,
        packageName: authorization.artifact.packageName,
        packageVersion: authorization.artifact.packageVersion,
      },
      conversationPolicyRevision: authorization.conversationPolicyRevision,
      ownerKinds: authorization.ownerKinds,
      planDigest: authorization.planDigest,
      planId: authorization.planId,
      revision: authorization.revision,
      state: authorization.state,
      vouchPolicyRevision: authorization.vouchPolicyRevision,
    },
    outcome,
  });

type ReceiptInput = {
  readonly authorization: PiRpcAuthorizationProjection;
  readonly commandId: string;
  readonly database: DatabaseSync;
  readonly method: "integration.apply.pi-rpc" | "integration.remove.pi-rpc";
  readonly outcome: "applied" | "revocation_started";
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const commitReceipt = (input: ReceiptInput): PersistedCommandResult => {
  const payloadJson = receiptPayload(input.authorization, input.outcome);
  return commitCommandInCurrentTransaction(
    input.database,
    {
      actorId: "actor_local_user",
      aggregateId: "pi-rpc",
      aggregateType: "integration-authorization",
      commandId: input.commandId,
      eventPayloadJson: payloadJson,
      eventType:
        input.outcome === "applied"
          ? "integration.authorization.applied"
          : "integration.authorization.revoking",
      method: input.method,
      requestDigest: input.requestDigest,
      resultJson: payloadJson,
      targetId: "pi-rpc",
      targetType: "integration-authorization",
    },
    input.recordedAt,
  );
};

const requireReceipt = (
  database: DatabaseSync,
  commandId: string,
  committed: PersistedCommandResult | undefined,
): CommandReceipt => {
  const persisted = committed ?? getPersistedCommand(database, commandId);
  if (persisted !== undefined)
    return commandReceiptFromPersisted(commandId, persisted);
  throw makeNodeRuntimeError(
    "storage_corrupt",
    "The Pi RPC integration authorization receipt was not persisted.",
  );
};

type ApplyInput = Parameters<
  PiRpcAuthorizationDatabaseOperations["applyPiRpcIntegrationAuthorization"]
>[0];

const applyStoredAuthorization = (
  database: DatabaseSync,
  input: ApplyInput,
  recordedAt: string,
): ApplyResult => {
  let committed: PersistedCommandResult | undefined;
  const result = applyPiRpcIntegrationAuthorization(database, {
    ...input,
    onNewResult: (created) => {
      input.verifyArtifactIdentity();
      committed = commitReceipt({
        authorization: created.authorization,
        commandId: input.commandId,
        database,
        method: "integration.apply.pi-rpc",
        outcome: "applied",
        recordedAt: created.recordedAt,
        requestDigest: input.requestDigest,
      });
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    receipt: requireReceipt(database, input.commandId, committed),
    recordedAt: result.recordedAt,
  };
};

type RevokeInput = Parameters<
  PiRpcAuthorizationDatabaseOperations["beginPiRpcIntegrationRevocation"]
>[0];

const beginStoredRevocation = (
  database: DatabaseSync,
  input: RevokeInput,
  recordedAt: string,
): RevokeResult => {
  let committed: PersistedCommandResult | undefined;
  const result = beginPiRpcIntegrationRevocation(database, {
    ...input,
    onNewResult: (created) => {
      committed = commitReceipt({
        authorization: created.authorization,
        commandId: input.commandId,
        database,
        method: "integration.remove.pi-rpc",
        outcome: "revocation_started",
        recordedAt: created.recordedAt,
        requestDigest: input.requestDigest,
      });
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    invalidatedIssuedPermits: result.invalidatedIssuedPermits,
    receipt: requireReceipt(database, input.commandId, committed),
    recordedAt: result.recordedAt,
  };
};

const makePlanOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  PiRpcAuthorizationDatabaseOperations,
  "createPiRpcIntegrationPlan" | "readPiRpcIntegrationPlan"
> => ({
  createPiRpcIntegrationPlan: (input) =>
    withStorage(semaphore, "The Pi RPC plan could not be persisted.", (at) =>
      createPiRpcIntegrationPlan(database, { ...input, recordedAt: at }),
    ).pipe(Effect.map((result) => result.plan)),
  readPiRpcIntegrationPlan: (planId) =>
    withStorage(semaphore, "The Pi RPC plan could not be read.", () =>
      readPiRpcIntegrationPlan(database, planId),
    ),
});

const makeAuthorizationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  PiRpcAuthorizationDatabaseOperations,
  | "applyPiRpcIntegrationAuthorization"
  | "beginPiRpcIntegrationRevocation"
  | "settlePiRpcIntegrationRevocation"
  | "showPiRpcIntegrationAuthorization"
> => ({
  applyPiRpcIntegrationAuthorization: (input) =>
    withStorage(
      semaphore,
      "The Pi RPC authorization could not be applied.",
      (at) => applyStoredAuthorization(database, input, at),
    ),
  beginPiRpcIntegrationRevocation: (input) =>
    withStorage(semaphore, "The Pi RPC revocation could not begin.", (at) =>
      beginStoredRevocation(database, input, at),
    ),
  settlePiRpcIntegrationRevocation: (input) =>
    withStorage(semaphore, "The Pi RPC revocation could not settle.", (at) =>
      settlePiRpcIntegrationRevocation(database, { ...input, recordedAt: at }),
    ),
  showPiRpcIntegrationAuthorization: () =>
    withStorage(semaphore, "The Pi RPC authorization could not be read.", () =>
      showPiRpcIntegrationAuthorization(database),
    ),
});

const makePermitOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): Pick<
  PiRpcAuthorizationDatabaseOperations,
  | "dispatchPiRpcIntegrationPermit"
  | "issuePiRpcIntegrationPermit"
  | "settlePiRpcIntegrationPermit"
  | "startPiRpcIntegrationPermit"
> => ({
  dispatchPiRpcIntegrationPermit: (input) =>
    withStorage(semaphore, "The Pi RPC permit could not dispatch.", (at) =>
      dispatchPiRpcIntegrationPermit(database, { ...input, recordedAt: at }),
    ),
  issuePiRpcIntegrationPermit: (input) =>
    withStorage(semaphore, "The Pi RPC permit could not be issued.", (at) =>
      issuePiRpcIntegrationPermit(database, { ...input, recordedAt: at }),
    ),
  settlePiRpcIntegrationPermit: (input) =>
    withStorage(semaphore, "The Pi RPC permit could not settle.", (at) =>
      settlePiRpcIntegrationPermit(database, { ...input, recordedAt: at }),
    ),
  startPiRpcIntegrationPermit: makeStartPermitOperation(database, semaphore),
});

const makeStartPermitOperation =
  (
    database: DatabaseSync,
    semaphore: Semaphore.Semaphore,
  ): PiRpcAuthorizationDatabaseOperations["startPiRpcIntegrationPermit"] =>
  (input) =>
    withStorage(semaphore, "The Pi RPC permit could not start.", (at) =>
      startPiRpcIntegrationPermit(database, {
        commandId: input.commandId,
        identity: input,
        permitId: input.permitId,
        processTreeId: input.processTreeId,
        recordedAt: at,
        requestDigest: input.requestDigest,
      }),
    );

export const makePiRpcAuthorizationDatabaseOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): PiRpcAuthorizationDatabaseOperations => ({
  ...makeAuthorizationOperations(database, semaphore),
  ...makePermitOperations(database, semaphore),
  ...makePlanOperations(database, semaphore),
});
