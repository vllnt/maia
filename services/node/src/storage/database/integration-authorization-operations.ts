import type { DatabaseSync } from "node:sqlite";

import type { CommandReceipt } from "@maiaos/protocol";
import { EXECUTOR_IDS } from "@maiaos/protocol";
import { DateTime, Effect, type Semaphore } from "effect";

import { commandReceiptFromPersisted } from "../../command-receipt/storage/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  applyIntegrationAuthorization,
  type AuthorizationProjection,
  beginIntegrationRevocation,
  createIntegrationPlan,
  type IntegrationPlanRecord,
  type IntegrationPlanTarget,
  type IntegrationPolicyRevisionSnapshot,
  readIntegrationPlan,
  settleIntegrationRevocation,
  showIntegrationAuthorization,
  type VendorIntegration,
  vendorIntegrationDescriptor,
} from "../../runtime/process/resource/integration-authorization/index.js";
import {
  commitCommandInCurrentTransaction,
  getPersistedCommand,
  type PersistedCommandResult,
} from "../journal/index.js";

import type { NodeDatabaseResource } from "./node-database.js";

type MutationResult = {
  readonly authorization: AuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly receipt: CommandReceipt;
  readonly recordedAt: string;
};

type ApplyInput = {
  readonly commandId: string;
  readonly planId: string;
  readonly policy: IntegrationPolicyRevisionSnapshot;
  readonly requestDigest: string;
  readonly verifyTargetIdentity: () => void;
};

type CommandIdentity = {
  readonly commandId: string;
  readonly requestDigest: string;
};

type SettleInput = CommandIdentity & {
  readonly outcome: "cleanup_unknown" | "revoked";
};

type SettleResult = {
  readonly authorization: AuthorizationProjection;
  readonly delivery: "duplicate" | "new";
  readonly recordedAt: string;
  readonly remainingUnsettledPermits: number;
};

type ShownAuthorization =
  | undefined
  | {
      readonly activeUnsettledPermits: number;
      readonly authorization: AuthorizationProjection;
      readonly revokingUnsettledPermits: number;
    };

/** One vendor's durable plan, apply, status, and revocation operations. */
type VendorIntegrationOperations<TIntegration extends VendorIntegration> = {
  readonly apply: (
    input: ApplyInput,
  ) => Effect.Effect<MutationResult, NodeRuntimeError>;
  readonly beginRevocation: (
    input: CommandIdentity,
  ) => Effect.Effect<
    MutationResult & { readonly invalidatedIssuedPermits: number },
    NodeRuntimeError
  >;
  readonly createPlan: (
    input: CommandIdentity & {
      readonly planId: string;
      readonly target: IntegrationPlanTarget;
    },
  ) => Effect.Effect<IntegrationPlanRecord<TIntegration>, NodeRuntimeError>;
  readonly readPlan: (
    planId: string,
  ) => Effect.Effect<
    IntegrationPlanRecord<TIntegration> | undefined,
    NodeRuntimeError
  >;
  readonly settleRevocation: (
    input: SettleInput,
  ) => Effect.Effect<SettleResult, NodeRuntimeError>;
  readonly show: () => Effect.Effect<ShownAuthorization, NodeRuntimeError>;
};

type ClaudeCodeOperations = VendorIntegrationOperations<
  typeof EXECUTOR_IDS.claudeCode
>;

export type ClaudeCodeIntegrationDatabaseOperations = {
  readonly applyClaudeCodeIntegrationAuthorization: ClaudeCodeOperations["apply"];
  readonly beginClaudeCodeIntegrationRevocation: ClaudeCodeOperations["beginRevocation"];
  readonly createClaudeCodeIntegrationPlan: ClaudeCodeOperations["createPlan"];
  readonly readClaudeCodeIntegrationPlan: ClaudeCodeOperations["readPlan"];
  readonly settleClaudeCodeIntegrationRevocation: ClaudeCodeOperations["settleRevocation"];
  /** Same shape as `showCodexIntegrationAuthorization`, for Claude Code. */
  readonly showClaudeCodeIntegrationAuthorization: ClaudeCodeOperations["show"];
};

type MaiaAgentOperations = VendorIntegrationOperations<
  typeof EXECUTOR_IDS.maiaAgent
>;

/** The same operations for the maia-agent integration (D-447). */
export type MaiaAgentIntegrationDatabaseOperations = {
  readonly applyMaiaAgentIntegrationAuthorization: MaiaAgentOperations["apply"];
  readonly beginMaiaAgentIntegrationRevocation: MaiaAgentOperations["beginRevocation"];
  readonly createMaiaAgentIntegrationPlan: MaiaAgentOperations["createPlan"];
  readonly readMaiaAgentIntegrationPlan: MaiaAgentOperations["readPlan"];
  readonly settleMaiaAgentIntegrationRevocation: MaiaAgentOperations["settleRevocation"];
  readonly showMaiaAgentIntegrationAuthorization: MaiaAgentOperations["show"];
};

type PiOperations = VendorIntegrationOperations<typeof EXECUTOR_IDS.pi>;

/** The same operations for the pi integration (D-447). */
export type PiIntegrationDatabaseOperations = {
  readonly applyPiIntegrationAuthorization: PiOperations["apply"];
  readonly beginPiIntegrationRevocation: PiOperations["beginRevocation"];
  readonly createPiIntegrationPlan: PiOperations["createPlan"];
  readonly readPiIntegrationPlan: PiOperations["readPlan"];
  readonly settlePiIntegrationRevocation: PiOperations["settleRevocation"];
  readonly showPiIntegrationAuthorization: PiOperations["show"];
};

/**
 * The approval of an ACP entry's integration, read by its id: the generic
 * adapter runs every entry, so it names no integration itself (H4).
 */
export type AcpIntegrationDatabaseOperations = {
  readonly showAcpIntegrationAuthorization: (
    integration: VendorIntegration,
  ) => Effect.Effect<ShownAuthorization, NodeRuntimeError>;
};

type IntegrationAuthorizationOperations = AcpIntegrationDatabaseOperations &
  ClaudeCodeIntegrationDatabaseOperations &
  MaiaAgentIntegrationDatabaseOperations &
  PiIntegrationDatabaseOperations &
  Pick<
    NodeDatabaseResource,
    | "applyCodexIntegrationAuthorization"
    | "beginCodexIntegrationRevocation"
    | "createCodexIntegrationPlan"
    | "readCodexIntegrationPlan"
    | "settleCodexIntegrationRevocation"
    | "showCodexIntegrationAuthorization"
  >;

type StorageContext<TIntegration extends VendorIntegration> = {
  readonly database: DatabaseSync;
  readonly integration: TIntegration;
  readonly semaphore: Semaphore.Semaphore;
};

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
  readonly integration: VendorIntegration;
  readonly method:
    | `integration.apply.${VendorIntegration}`
    | `integration.remove.${VendorIntegration}`;
  readonly outcome: "applied" | "revocation_started";
  readonly recordedAt: string;
  readonly requestDigest: string;
};

const integrationPersistedCommand = (
  input: IntegrationReceiptInput,
  payloadJson: string,
) => ({
  actorId: "actor_local_user",
  aggregateId: input.integration,
  aggregateType: "integration-authorization",
  commandId: input.commandId,
  eventPayloadJson: payloadJson,
  eventType: input.eventType,
  method: input.method,
  requestDigest: input.requestDigest,
  resultJson: payloadJson,
  targetId: input.integration,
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

const commitAppliedReceipt = (
  context: StorageContext<VendorIntegration>,
  input: ApplyInput,
  created: IntegrationMutationResult,
) =>
  commitIntegrationReceipt({
    authorization: created.authorization,
    commandId: input.commandId,
    database: context.database,
    eventType: "integration.authorization.applied",
    integration: context.integration,
    method: `integration.apply.${context.integration}`,
    outcome: "applied",
    recordedAt: created.recordedAt,
    requestDigest: input.requestDigest,
  });

const applyStoredAuthorization = (
  context: StorageContext<VendorIntegration>,
  input: ApplyInput,
  recordedAt: string,
): MutationResult => {
  let committed: PersistedCommandResult | undefined;
  const result = applyIntegrationAuthorization(context.database, {
    ...input,
    integration: context.integration,
    onNewResult: (created) => {
      input.verifyTargetIdentity();
      committed = commitAppliedReceipt(context, input, created);
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    receipt: requireIntegrationReceipt(
      context.database,
      input.commandId,
      committed,
    ),
    recordedAt: result.recordedAt,
  };
};

const commitRevokingReceipt = (
  context: StorageContext<VendorIntegration>,
  input: CommandIdentity,
  created: IntegrationMutationResult,
) =>
  commitIntegrationReceipt({
    authorization: created.authorization,
    commandId: input.commandId,
    database: context.database,
    eventType: "integration.authorization.revoking",
    integration: context.integration,
    method: `integration.remove.${context.integration}`,
    outcome: "revocation_started",
    recordedAt: created.recordedAt,
    requestDigest: input.requestDigest,
  });

const beginStoredRevocation = (
  context: StorageContext<VendorIntegration>,
  input: CommandIdentity,
  recordedAt: string,
) => {
  let committed: PersistedCommandResult | undefined;
  const result = beginIntegrationRevocation(context.database, {
    ...input,
    integration: context.integration,
    onNewResult: (created) => {
      committed = commitRevokingReceipt(context, input, created);
    },
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    invalidatedIssuedPermits: result.invalidatedIssuedPermits,
    receipt: requireIntegrationReceipt(
      context.database,
      input.commandId,
      committed,
    ),
    recordedAt: result.recordedAt,
  };
};

const settleStoredRevocation = (
  context: StorageContext<VendorIntegration>,
  input: SettleInput,
  recordedAt: string,
): SettleResult => {
  const result = settleIntegrationRevocation(context.database, {
    ...input,
    integration: context.integration,
    recordedAt,
  });
  return {
    authorization: result.authorization,
    delivery: result.delivery,
    recordedAt: result.recordedAt,
    remainingUnsettledPermits: result.remainingUnsettledPermits,
  };
};

const makeMutationOperations = (
  context: StorageContext<VendorIntegration>,
): Pick<
  VendorIntegrationOperations<VendorIntegration>,
  "apply" | "beginRevocation" | "settleRevocation"
> => {
  const label = vendorIntegrationDescriptor(context.integration).label;
  return {
    apply: (input) =>
      withIntegrationStorage(
        context.semaphore,
        `The ${label} integration authorization could not be applied.`,
        (recordedAt) => applyStoredAuthorization(context, input, recordedAt),
      ),
    beginRevocation: (input) =>
      withIntegrationStorage(
        context.semaphore,
        `The ${label} integration authorization revocation could not begin.`,
        (recordedAt) => beginStoredRevocation(context, input, recordedAt),
      ),
    settleRevocation: (input) =>
      withIntegrationStorage(
        context.semaphore,
        `The ${label} integration authorization revocation could not be settled.`,
        (recordedAt) => settleStoredRevocation(context, input, recordedAt),
      ),
  };
};

const makePlanCreation = <TIntegration extends VendorIntegration>(
  context: StorageContext<TIntegration>,
): VendorIntegrationOperations<TIntegration>["createPlan"] => {
  const { database, integration, semaphore } = context;
  const label = vendorIntegrationDescriptor(integration).label;
  return (input) =>
    withIntegrationStorage(
      semaphore,
      `The ${label} integration plan could not be persisted.`,
      (recordedAt) =>
        createIntegrationPlan(database, { ...input, integration, recordedAt })
          .plan,
    );
};

const makeReadOperations = <TIntegration extends VendorIntegration>(
  context: StorageContext<TIntegration>,
): Pick<VendorIntegrationOperations<TIntegration>, "readPlan" | "show"> => {
  const { database, integration, semaphore } = context;
  const label = vendorIntegrationDescriptor(integration).label;
  return {
    readPlan: (planId) =>
      withIntegrationStorage(
        semaphore,
        `The ${label} integration plan could not be read.`,
        () => readIntegrationPlan(database, { integration, planId }),
      ),
    show: () =>
      withIntegrationStorage(
        semaphore,
        `The ${label} integration authorization could not be read.`,
        () => showIntegrationAuthorization(database, integration),
      ),
  };
};

const makeVendorIntegrationOperations = <
  TIntegration extends VendorIntegration,
>(
  context: StorageContext<TIntegration>,
): VendorIntegrationOperations<TIntegration> => ({
  ...makeMutationOperations(context),
  ...makeReadOperations(context),
  createPlan: makePlanCreation(context),
});

const vendorOperations =
  (database: DatabaseSync, semaphore: Semaphore.Semaphore) =>
  <TIntegration extends VendorIntegration>(integration: TIntegration) =>
    makeVendorIntegrationOperations({ database, integration, semaphore });

/** The two Pi RPC integrations' operations (D-447). */
const piRpcOperations = (operationsOf: ReturnType<typeof vendorOperations>) => {
  const maiaAgent = operationsOf(EXECUTOR_IDS.maiaAgent);
  const pi = operationsOf(EXECUTOR_IDS.pi);
  return {
    applyMaiaAgentIntegrationAuthorization: maiaAgent.apply,
    applyPiIntegrationAuthorization: pi.apply,
    beginMaiaAgentIntegrationRevocation: maiaAgent.beginRevocation,
    beginPiIntegrationRevocation: pi.beginRevocation,
    createMaiaAgentIntegrationPlan: maiaAgent.createPlan,
    createPiIntegrationPlan: pi.createPlan,
    readMaiaAgentIntegrationPlan: maiaAgent.readPlan,
    readPiIntegrationPlan: pi.readPlan,
    settleMaiaAgentIntegrationRevocation: maiaAgent.settleRevocation,
    settlePiIntegrationRevocation: pi.settleRevocation,
    showMaiaAgentIntegrationAuthorization: maiaAgent.show,
    showPiIntegrationAuthorization: pi.show,
  };
};

export const makeIntegrationAuthorizationOperations = (
  database: DatabaseSync,
  semaphore: Semaphore.Semaphore,
): IntegrationAuthorizationOperations => {
  const operationsOf = vendorOperations(database, semaphore);
  const codex = operationsOf("codex");
  const claudeCode = operationsOf(EXECUTOR_IDS.claudeCode);
  return {
    ...piRpcOperations(operationsOf),
    applyClaudeCodeIntegrationAuthorization: claudeCode.apply,
    applyCodexIntegrationAuthorization: codex.apply,
    beginClaudeCodeIntegrationRevocation: claudeCode.beginRevocation,
    beginCodexIntegrationRevocation: codex.beginRevocation,
    createClaudeCodeIntegrationPlan: claudeCode.createPlan,
    createCodexIntegrationPlan: codex.createPlan,
    readClaudeCodeIntegrationPlan: claudeCode.readPlan,
    readCodexIntegrationPlan: codex.readPlan,
    settleClaudeCodeIntegrationRevocation: claudeCode.settleRevocation,
    settleCodexIntegrationRevocation: codex.settleRevocation,
    showAcpIntegrationAuthorization: (integration) =>
      operationsOf(integration).show(),
    showClaudeCodeIntegrationAuthorization: claudeCode.show,
    showCodexIntegrationAuthorization: codex.show,
  };
};
