import {
  executionCatalogGetResultSchema,
  installedHarnessListResultSchema,
  integrationApplyAntigravityResultSchema,
  integrationApplyClaudeCodeResultSchema,
  integrationApplyCodexResultSchema,
  integrationApplyGrokCliResultSchema,
  integrationApplyMaiaAgentResultSchema,
  integrationApplyPiResultSchema,
  integrationApplyPiRpcResultSchema,
  integrationPlanAntigravityResultSchema,
  integrationPlanClaudeCodeResultSchema,
  integrationPlanCodexResultSchema,
  integrationPlanGrokCliResultSchema,
  integrationPlanMaiaAgentResultSchema,
  integrationPlanPiResultSchema,
  integrationPlanPiRpcResultSchema,
  integrationRemoveAntigravityResultSchema,
  integrationRemoveClaudeCodeResultSchema,
  integrationRemoveCodexResultSchema,
  integrationRemoveGrokCliResultSchema,
  integrationRemoveMaiaAgentResultSchema,
  integrationRemovePiResultSchema,
  integrationRemovePiRpcResultSchema,
  integrationStatusAntigravityResultSchema,
  integrationStatusClaudeCodeResultSchema,
  integrationStatusCodexResultSchema,
  integrationStatusGrokCliResultSchema,
  integrationStatusMaiaAgentResultSchema,
  integrationStatusPiResultSchema,
  integrationStatusPiRpcResultSchema,
  invocationContextShowResultSchema,
  liveTerminalCloseResultSchema,
  liveTerminalControllerAcquireResultSchema,
  liveTerminalControllerReleaseResultSchema,
  liveTerminalControllerRequestResultSchema,
  liveTerminalControllerRequestShowResultSchema,
  liveTerminalResizeResultSchema,
  liveTerminalSignalResultSchema,
  liveTerminalWriteResultSchema,
  localNodeShutdownResultSchema,
  localNodeStatusResultSchema,
  monitorBootstrapCreateResultSchema,
  orchestrationDispatchSettleTerminalResultSchema,
  orchestrationDispatchShowResultSchema,
  orchestrationInboxAckResultSchema,
  orchestrationInboxCheckResultSchema,
  orchestrationQuestionCancelResultSchema,
  orchestrationQuestionOpenResultSchema,
  orchestrationQuestionReplyResultSchema,
  orchestrationRunCreateResultSchema,
  orchestrationRunListResultSchema,
  orchestrationRunShowResultSchema,
  orchestrationTaskListResultSchema,
  orchestrationTaskShowResultSchema,
  protocolErrorEnvelopeSchema,
  receiptGetResultSchema,
  receiptListResultSchema,
  runtimeProbeResultSchema,
  sessionArchiveResultSchema,
  sessionCreateResultSchema,
  sessionDiffResultSchema,
  sessionEventsListResultSchema,
  sessionListResultSchema,
  sessionObserveResultSchema,
  sessionResumeResultSchema,
  sessionShowResultSchema,
  sessionStartResultSchema,
  sessionStopResultSchema,
  sessionUsageLimitSetResultSchema,
  sessionWaitResultSchema,
  terminalCreateResultSchema,
  terminalEventsListResultSchema,
  terminalListResultSchema,
  terminalReadResultSchema,
  terminalScreenResultSchema,
  terminalShowResultSchema,
  terminalWaitResultSchema,
  turnAttachmentPolicyResultSchema,
  turnAttachmentReadResultSchema,
  turnCancelResultSchema,
  turnInterruptResultSchema,
  turnQueueEditResultSchema,
  turnQueueListResultSchema,
  turnQueuePromoteResultSchema,
  turnSendResultSchema,
  turnShowResultSchema,
  turnWaitResultSchema,
  workspaceExecutionConfigureResultSchema,
  workspaceExecutionShowResultSchema,
} from "@maiaos/protocol";
import {
  executionCommandRunResultSchema,
  executionFileReadResultSchema,
  type ExecutionPlacementCreateParameters,
  type ExecutionPlacementCreateResult,
  executionPlacementCreateResultSchema,
  type ExecutionPlacementShowParameters,
  type ExecutionPlacementShowResult,
  executionPlacementShowResultSchema,
  executionWorktreeCheckpointCreateResultSchema,
  executionWorktreeCheckpointShowResultSchema,
  type ExecutionWorktreeCreateParameters,
  type ExecutionWorktreeCreateResult,
  executionWorktreeCreateResultSchema,
  type ExecutionWorktreeImportParameters,
  type ExecutionWorktreeImportResult,
  executionWorktreeImportResultSchema,
  type ExecutionWorktreeReconcileParameters,
  executionWorktreeReconcileResultSchema,
  type ExecutionWorktreeRemoveApplyParameters,
  executionWorktreeRemoveApplyResultSchema,
  executionWorktreeRemovePlanResultSchema,
  executionWorktreeStatusResultSchema,
} from "@maiaos/protocol/execution-candidate";
import * as Effect from "effect/Effect";

import { makeAgentPermissionOperations } from "../agent-permission/effect.js";
import { makeAgentsOperations } from "../agents/effect.js";
import { makeApprovalOperations } from "../approval/effect.js";
import { makeBoardOperations } from "../board/effect.js";
import { makeCallOperation } from "../call/effect.js";
import type { LocalNodeEffectCallClient } from "../call/index.js";
import { makeConnectionOperations } from "../connection/effect.js";
import { makeContainerOperations } from "../container/effect.js";
import { makeDiscoveryOperations } from "../discovery/effect.js";
import { makeExecutionRelocationOperations } from "../execution/effect.js";
import { makeGithubOperations } from "../github/effect.js";
import { makeGoalOperations } from "../goal/effect.js";
import { makeHoldOperations } from "../hold/effect.js";
import { makeInboxOperations } from "../inbox/effect.js";
import { makeInteractionOperations } from "../interaction/effect.js";
import { makeMcpServersOperations } from "../mcp-servers/effect.js";
import { makeNodeSnapshotOperations } from "../node-snapshot/effect.js";
import { makeNodeUpdateOperations } from "../node-update/effect.js";
import { makePairingOperations } from "../pairing/effect.js";
import { makePortLeaseOperations } from "../port-lease/effect.js";
import { makePresentationOperations } from "../presentation/effect.js";
import { makePrincipalOperations } from "../principal/effect.js";
import { makeProjectGuardOperations } from "../project-guard/effect.js";
import { makeProjectKnowledgeOperations } from "../project-knowledge/effect.js";
import { makeProjectLinksOperations } from "../project-links/effect.js";
import { makeProjectPageOperations } from "../project-page/effect.js";
import { makeProjectWorkspaceOperations } from "../project-workspace/effect.js";
import { makeProviderPoolOperations } from "../provider-pool/effect.js";
import { makeReachOperations } from "../reach/effect.js";
import { makeRemoteNodeOperations } from "../remote-node/effect.js";
import {
  type EffectClient,
  fromPromiseTransport,
  type LocalNodeEffectRequester,
  makeLocalNodeEffectRequester,
} from "../request/effect.js";
import {
  type LocalNodeRequestOptions,
  MaiaClientError,
  type MaiaTransport,
} from "../request/index.js";
import { makeRoutineOperations } from "../routine/effect.js";
import { makeRunLedgerOperations } from "../run-ledger/effect.js";
import { makeSecretOperations } from "../secret/effect.js";
import {
  makeSessionBackgroundOperations,
  makeSessionBranchingOperations,
  makeSessionGitOperations,
  makeSessionMailboxOperations,
  makeSessionMarksOperations,
  makeSessionNavigationOperations,
  makeTurnSteerOperations,
} from "../session/effect.js";
import { makeSkillsSyncOperations } from "../skills-sync/effect.js";
import { makeTeamWorkspaceOperations } from "../team-workspace/effect.js";
import { makeTriggerOperations } from "../trigger/effect.js";
import {
  makeVoiceManagedTurnOperations,
  makeVoicePiRelayOperations,
} from "../voice/effect.js";
import { makeWebhooksOperations } from "../webhooks/effect.js";

import type { LocalNodeClient } from "./local-node-client.js";

/** The Local Node client as Effect values: the same operations, failing with MaiaClientError. */
/** Every operation as an Effect; the typed call keeps its per-method types. */
export type LocalNodeEffectClient = EffectClient<
  Omit<LocalNodeClient, "call">
> &
  LocalNodeEffectCallClient<MaiaClientError>;

const makeInvocationContextOperations = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "showCurrentContext"> => ({
  showCurrentContext: (parameters, options) =>
    request(
      { method: "context.show", parameters },
      invocationContextShowResultSchema,
      options,
    ),
});

/** Older Nodes can refuse the optional status detail before they read the request ID. */
const refusedHostHealth = (error: MaiaClientError): boolean => {
  if (
    error.remoteError?.code === "frame_invalid" ||
    (error.synthetic && error.remoteError?.code === "protocol_incompatible")
  )
    return true;
  const cause: unknown = error.cause;
  if (error.code === "invalid_request")
    return (
      error.message === "The bridged request failed runtime validation." ||
      (typeof cause === "object" &&
        cause !== null &&
        "reason" in cause &&
        cause.reason === "request_denied")
    );
  if (error.code !== "outcome_unknown" && error.code !== "correlation_mismatch")
    return false;
  const response = protocolErrorEnvelopeSchema.safeParse(cause);
  return (
    response.success &&
    response.data.correlationId === undefined &&
    response.data.payload.error.code === "frame_invalid"
  );
};

const makeStatus =
  (request: LocalNodeEffectRequester): LocalNodeEffectClient["status"] =>
  ({ hostHealth, ...options }) => {
    const read = (parameters: { readonly hostHealth?: "pressure" | true }) =>
      request(
        { method: "node.status", parameters },
        localNodeStatusResultSchema,
        options,
      );
    if (hostHealth === undefined) return read({});
    const legacy = read({ hostHealth: true }).pipe(
      Effect.catch((error) =>
        refusedHostHealth(error) ? read({}) : Effect.fail(error),
      ),
    );
    return hostHealth === true
      ? legacy
      : read({ hostHealth }).pipe(
          Effect.catch((error) =>
            refusedHostHealth(error) ? legacy : Effect.fail(error),
          ),
        );
  };

const makeLifecycleOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "createMonitorBootstrap" | "shutdown" | "status"
> => ({
  createMonitorBootstrap: (options) =>
    request(
      { method: "monitor.bootstrap.create", parameters: {} },
      monitorBootstrapCreateResultSchema,
      options,
    ),
  shutdown: (options) =>
    request(
      { method: "node.shutdown", parameters: {} },
      localNodeShutdownResultSchema,
      options,
    ),
  status: makeStatus(request),
});

const makeExecutionCatalogOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "configureWorkspaceExecution"
  | "readExecutionCatalog"
  | "showWorkspaceExecution"
> => ({
  configureWorkspaceExecution: (parameters, options) =>
    request(
      { method: "workspace.execution.configure", parameters },
      workspaceExecutionConfigureResultSchema,
      options,
    ),
  readExecutionCatalog: (parameters, options) =>
    request(
      { method: "execution.catalog.get", parameters },
      executionCatalogGetResultSchema,
      options,
    ),
  showWorkspaceExecution: (parameters, options) =>
    request(
      { method: "workspace.execution.show", parameters },
      workspaceExecutionShowResultSchema,
      options,
    ),
});

const placementOwnerMatches = (
  result: ExecutionPlacementCreateResult | ExecutionPlacementShowResult,
  expected: ExecutionPlacementShowParameters,
): boolean =>
  expected.kind === "session"
    ? result.placement.kind === "session" &&
      result.placement.sessionId === expected.ownerId
    : result.placement.kind === "attempt" &&
      result.placement.attemptId === expected.ownerId;

const requirePlacementOwner = <
  TResult extends ExecutionPlacementCreateResult | ExecutionPlacementShowResult,
>(
  result: TResult,
  expected: ExecutionPlacementShowParameters,
): Effect.Effect<TResult, MaiaClientError> =>
  placementOwnerMatches(result, expected)
    ? Effect.succeed(result)
    : Effect.fail(
        new MaiaClientError(
          "invalid_response",
          "The execution placement response owner did not match the request.",
        ),
      );

const placementSnapshotsMatch = (
  result: ExecutionPlacementCreateResult,
  parameters: ExecutionPlacementCreateParameters,
): boolean => {
  const placement = result.placement;
  const ownerRevisionMatches =
    "sessionId" in parameters
      ? placement.kind === "session" &&
        placement.sessionRevision === parameters.expectedSessionRevision
      : placement.kind === "attempt" &&
        placement.attemptRevision === parameters.expectedAttemptRevision;
  return (
    ownerRevisionMatches &&
    placement.instanceId === parameters.instanceId &&
    placement.instanceRevision === parameters.expectedInstanceRevision &&
    placement.workspaceRevision === parameters.expectedWorkspaceRevision
  );
};

const requireCreatedPlacement = (
  result: ExecutionPlacementCreateResult,
  parameters: ExecutionPlacementCreateParameters,
): Effect.Effect<ExecutionPlacementCreateResult, MaiaClientError> => {
  const owner =
    "sessionId" in parameters
      ? ({ kind: "session", ownerId: parameters.sessionId } as const)
      : ({ kind: "attempt", ownerId: parameters.attemptId } as const);
  return requirePlacementOwner(result, owner).pipe(
    Effect.filterOrFail(
      (placed) => placementSnapshotsMatch(placed, parameters),
      () =>
        new MaiaClientError(
          "invalid_response",
          "The execution placement response snapshots did not match the request.",
        ),
    ),
  );
};

const makeExecutionPlacementOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "createExecutionPlacement" | "showExecutionPlacement"
> => ({
  createExecutionPlacement: (parameters, options) =>
    request(
      { method: "execution.placement.create", parameters },
      executionPlacementCreateResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) => requireCreatedPlacement(result, parameters)),
    ),
  showExecutionPlacement: (parameters, options) =>
    request(
      { method: "execution.placement.show", parameters },
      executionPlacementShowResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) => requirePlacementOwner(result, parameters)),
    ),
});

const makeExecutionCommandOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "readExecutionFile" | "runExecutionCommand"
> => ({
  readExecutionFile: (parameters, options) =>
    request(
      { method: "execution.file.read", parameters },
      executionFileReadResultSchema,
      options,
    ),
  runExecutionCommand: (parameters, options) =>
    request(
      { method: "execution.command.run", parameters },
      executionCommandRunResultSchema,
      options,
    ),
});

/** The result when the worktree response echoes the request; an invalid response otherwise. */
const matchedWorktree = <TResult>(
  result: TResult,
  matches: boolean,
): Effect.Effect<TResult, MaiaClientError> =>
  matches
    ? Effect.succeed(result)
    : Effect.fail(
        new MaiaClientError(
          "invalid_response",
          "The execution worktree response did not match the request.",
        ),
      );

const requireWorktreeMutation = <
  TResult extends ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult,
>(
  result: TResult,
  parameters:
    ExecutionWorktreeCreateParameters | ExecutionWorktreeImportParameters,
): Effect.Effect<TResult, MaiaClientError> =>
  matchedWorktree(
    result,
    result.operation.commandId === parameters.commandId &&
      result.operation.repositoryId === parameters.repositoryId,
  );

const requestExecutionWorktreeReconcile = (
  request: LocalNodeEffectRequester,
  parameters: ExecutionWorktreeReconcileParameters,
  options: LocalNodeRequestOptions,
) =>
  request(
    { method: "execution.worktree.reconcile", parameters },
    executionWorktreeReconcileResultSchema,
    options,
  ).pipe(
    Effect.flatMap((result) =>
      matchedWorktree(
        result,
        result.operation.id === parameters.operationId &&
          result.receipt.commandId === parameters.commandId,
      ),
    ),
  );

const requestExecutionWorktreeRemove = (
  request: LocalNodeEffectRequester,
  parameters: ExecutionWorktreeRemoveApplyParameters,
  options: LocalNodeRequestOptions,
) =>
  request(
    { method: "execution.worktree.remove.apply", parameters },
    executionWorktreeRemoveApplyResultSchema,
    options,
  ).pipe(
    Effect.flatMap((result) =>
      matchedWorktree(
        result,
        result.operation.workspaceId === parameters.workspaceId &&
          result.receipt.commandId === parameters.commandId,
      ),
    ),
  );

const makeExecutionWorktreeCreation = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "createExecutionWorktree" | "importExecutionWorktree"
> => ({
  createExecutionWorktree: (parameters, options) =>
    request(
      { method: "execution.worktree.create", parameters },
      executionWorktreeCreateResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) => requireWorktreeMutation(result, parameters)),
    ),
  importExecutionWorktree: (parameters, options) =>
    request(
      { method: "execution.worktree.import", parameters },
      executionWorktreeImportResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) => requireWorktreeMutation(result, parameters)),
    ),
});

const makeExecutionWorktreeSettlement = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "reconcileExecutionWorktree" | "removeExecutionWorktree"
> => ({
  reconcileExecutionWorktree: (parameters, options) =>
    requestExecutionWorktreeReconcile(request, parameters, options),
  removeExecutionWorktree: (parameters, options) =>
    requestExecutionWorktreeRemove(request, parameters, options),
});

const makeExecutionWorktreeReads = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planExecutionWorktreeRemove" | "showExecutionWorktreeStatus"
> => ({
  planExecutionWorktreeRemove: (parameters, options) =>
    request(
      { method: "execution.worktree.remove.plan", parameters },
      executionWorktreeRemovePlanResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) =>
        matchedWorktree(
          result,
          result.plan.workspaceId === parameters.workspaceId,
        ),
      ),
    ),
  showExecutionWorktreeStatus: (parameters, options) =>
    request(
      { method: "execution.worktree.status", parameters },
      executionWorktreeStatusResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) =>
        matchedWorktree(result, result.workspace.id === parameters.workspaceId),
      ),
    ),
});

const makeExecutionCheckpointRead = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "showExecutionCheckpoint"> => ({
  showExecutionCheckpoint: (parameters, options) =>
    request(
      { method: "execution.checkpoint.show", parameters },
      executionWorktreeCheckpointShowResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) =>
        matchedWorktree(
          result,
          result.checkpoint.id === parameters.checkpointId,
        ),
      ),
    ),
});

const makeExecutionCheckpointMutation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "createExecutionCheckpoint"> => ({
  createExecutionCheckpoint: (parameters, options) =>
    request(
      { method: "execution.checkpoint.create", parameters },
      executionWorktreeCheckpointCreateResultSchema,
      options,
    ).pipe(
      Effect.flatMap((result) =>
        matchedWorktree(
          result,
          result.operation.commandId === parameters.commandId &&
            result.operation.instanceId === parameters.instanceId,
        ),
      ),
    ),
});

const makeExecutionOperations = (request: LocalNodeEffectRequester) => ({
  ...makeExecutionCatalogOperations(request),
  ...makeExecutionCheckpointMutation(request),
  ...makeExecutionCheckpointRead(request),
  ...makeExecutionCommandOperations(request),
  ...makeExecutionPlacementOperations(request),
  ...makeExecutionWorktreeCreation(request),
  ...makeExecutionWorktreeReads(request),
  ...makeExecutionWorktreeSettlement(request),
});

const makeReceiptOperations = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "getReceipt" | "listReceipts"> => ({
  getReceipt: (parameters, options) =>
    request(
      { method: "receipt.get", parameters },
      receiptGetResultSchema,
      options,
    ),
  listReceipts: (parameters, options) =>
    request(
      { method: "receipt.list", parameters },
      receiptListResultSchema,
      options,
    ),
});

const makeIntegrationAuthorizationApplyOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "applyClaudeCodeIntegration"
  | "applyCodexIntegration"
  | "applyPiRpcIntegration"
> => ({
  applyClaudeCodeIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.claude-code", parameters },
      integrationApplyClaudeCodeResultSchema,
      options,
    ),
  applyCodexIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.codex", parameters },
      integrationApplyCodexResultSchema,
      options,
    ),
  applyPiRpcIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.pi-rpc", parameters },
      integrationApplyPiRpcResultSchema,
      options,
    ),
});

const makeIntegrationAuthorizationRemoveOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "removeClaudeCodeIntegration"
  | "removeCodexIntegration"
  | "removePiRpcIntegration"
> => ({
  removeClaudeCodeIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.claude-code", parameters },
      integrationRemoveClaudeCodeResultSchema,
      options,
    ),
  removeCodexIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.codex", parameters },
      integrationRemoveCodexResultSchema,
      options,
    ),
  removePiRpcIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.pi-rpc", parameters },
      integrationRemovePiRpcResultSchema,
      options,
    ),
});

const makeIntegrationAuthorizationPlanOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planClaudeCodeIntegration" | "planCodexIntegration" | "planPiRpcIntegration"
> => ({
  planClaudeCodeIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.claude-code", parameters },
      integrationPlanClaudeCodeResultSchema,
      options,
    ),
  planCodexIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.codex", parameters },
      integrationPlanCodexResultSchema,
      options,
    ),
  planPiRpcIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.pi-rpc", parameters },
      integrationPlanPiRpcResultSchema,
      options,
    ),
});

const makeIntegrationAuthorizationStatusOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "statusClaudeCodeIntegration"
  | "statusCodexIntegration"
  | "statusPiRpcIntegration"
> => ({
  statusClaudeCodeIntegration: (parameters, options) =>
    request(
      { method: "integration.status.claude-code", parameters },
      integrationStatusClaudeCodeResultSchema,
      options,
    ),
  statusCodexIntegration: (parameters, options) =>
    request(
      { method: "integration.status.codex", parameters },
      integrationStatusCodexResultSchema,
      options,
    ),
  statusPiRpcIntegration: (parameters, options) =>
    request(
      { method: "integration.status.pi-rpc", parameters },
      integrationStatusPiRpcResultSchema,
      options,
    ),
});

const makeMaiaAgentIntegrationMutations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "applyMaiaAgentIntegration" | "removeMaiaAgentIntegration"
> => ({
  applyMaiaAgentIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.maia-agent", parameters },
      integrationApplyMaiaAgentResultSchema,
      options,
    ),
  removeMaiaAgentIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.maia-agent", parameters },
      integrationRemoveMaiaAgentResultSchema,
      options,
    ),
});

const makeMaiaAgentIntegrationReads = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planMaiaAgentIntegration" | "statusMaiaAgentIntegration"
> => ({
  planMaiaAgentIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.maia-agent", parameters },
      integrationPlanMaiaAgentResultSchema,
      options,
    ),
  statusMaiaAgentIntegration: (parameters, options) =>
    request(
      { method: "integration.status.maia-agent", parameters },
      integrationStatusMaiaAgentResultSchema,
      options,
    ),
});

const makePiIntegrationMutations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "applyPiIntegration" | "removePiIntegration"
> => ({
  applyPiIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.pi", parameters },
      integrationApplyPiResultSchema,
      options,
    ),
  removePiIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.pi", parameters },
      integrationRemovePiResultSchema,
      options,
    ),
});

const makePiIntegrationReads = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planPiIntegration" | "statusPiIntegration"
> => ({
  planPiIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.pi", parameters },
      integrationPlanPiResultSchema,
      options,
    ),
  statusPiIntegration: (parameters, options) =>
    request(
      { method: "integration.status.pi", parameters },
      integrationStatusPiResultSchema,
      options,
    ),
});

const makeAntigravityIntegrationMutations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "applyAntigravityIntegration" | "removeAntigravityIntegration"
> => ({
  applyAntigravityIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.antigravity", parameters },
      integrationApplyAntigravityResultSchema,
      options,
    ),
  removeAntigravityIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.antigravity", parameters },
      integrationRemoveAntigravityResultSchema,
      options,
    ),
});

const makeAntigravityIntegrationReads = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planAntigravityIntegration" | "statusAntigravityIntegration"
> => ({
  planAntigravityIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.antigravity", parameters },
      integrationPlanAntigravityResultSchema,
      options,
    ),
  statusAntigravityIntegration: (parameters, options) =>
    request(
      { method: "integration.status.antigravity", parameters },
      integrationStatusAntigravityResultSchema,
      options,
    ),
});

const makeGrokCliIntegrationMutations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "applyGrokCliIntegration" | "removeGrokCliIntegration"
> => ({
  applyGrokCliIntegration: (parameters, options) =>
    request(
      { method: "integration.apply.grok-cli", parameters },
      integrationApplyGrokCliResultSchema,
      options,
    ),
  removeGrokCliIntegration: (parameters, options) =>
    request(
      { method: "integration.remove.grok-cli", parameters },
      integrationRemoveGrokCliResultSchema,
      options,
    ),
});

const makeGrokCliIntegrationReads = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "planGrokCliIntegration" | "statusGrokCliIntegration"
> => ({
  planGrokCliIntegration: (parameters, options) =>
    request(
      { method: "integration.plan.grok-cli", parameters },
      integrationPlanGrokCliResultSchema,
      options,
    ),
  statusGrokCliIntegration: (parameters, options) =>
    request(
      { method: "integration.status.grok-cli", parameters },
      integrationStatusGrokCliResultSchema,
      options,
    ),
});

const makeIntegrationAuthorizationOperations = (
  request: LocalNodeEffectRequester,
) => ({
  ...makeAntigravityIntegrationMutations(request),
  ...makeAntigravityIntegrationReads(request),
  ...makeGrokCliIntegrationMutations(request),
  ...makeGrokCliIntegrationReads(request),
  ...makeIntegrationAuthorizationApplyOperations(request),
  ...makeIntegrationAuthorizationPlanOperations(request),
  ...makeIntegrationAuthorizationRemoveOperations(request),
  ...makeIntegrationAuthorizationStatusOperations(request),
  ...makeMaiaAgentIntegrationMutations(request),
  ...makeMaiaAgentIntegrationReads(request),
  ...makePiIntegrationMutations(request),
  ...makePiIntegrationReads(request),
});

const makeRuntimeOperations = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "listInstalledHarnesses" | "probeRuntime"> => ({
  listInstalledHarnesses: (parameters, options) =>
    request(
      { method: "harness.installed.list", parameters },
      installedHarnessListResultSchema,
      options,
    ),
  probeRuntime: (parameters, options) =>
    request(
      { method: "runtime.probe", parameters },
      runtimeProbeResultSchema,
      options,
    ),
});

type SessionCommandOperations = Pick<
  LocalNodeEffectClient,
  "createSession" | "setSessionUsageLimit" | "startSession"
>;

const makeSessionCommandOperations = (
  request: LocalNodeEffectRequester,
): SessionCommandOperations => ({
  createSession: (parameters, options) =>
    request(
      { method: "session.create", parameters },
      sessionCreateResultSchema,
      options,
    ),
  setSessionUsageLimit: (parameters, options) =>
    request(
      { method: "session.usage-limit.set", parameters },
      sessionUsageLimitSetResultSchema,
      options,
    ),
  startSession: (parameters, options) =>
    request(
      { method: "session.start", parameters },
      sessionStartResultSchema,
      options,
    ),
});

type SessionLifecycleOperations = Pick<
  LocalNodeEffectClient,
  "archiveSession" | "diffSession" | "resumeSession" | "stopSession"
>;

const makeSessionLifecycleOperations = (
  request: LocalNodeEffectRequester,
): SessionLifecycleOperations => ({
  archiveSession: (parameters, options) =>
    request(
      { method: "session.archive", parameters },
      sessionArchiveResultSchema,
      options,
    ),
  diffSession: (parameters, options) =>
    request(
      { method: "session.diff", parameters },
      sessionDiffResultSchema,
      options,
    ),
  resumeSession: (parameters, options) =>
    request(
      { method: "session.resume", parameters },
      sessionResumeResultSchema,
      options,
    ),
  stopSession: (parameters, options) =>
    request(
      { method: "session.stop", parameters },
      sessionStopResultSchema,
      options,
    ),
});

type SessionQueryOperations = Pick<
  LocalNodeEffectClient,
  "listSessionEvents" | "listSessions" | "observeSessions" | "showSession"
>;

const makeSessionQueryOperations = (
  request: LocalNodeEffectRequester,
): SessionQueryOperations => ({
  listSessionEvents: (parameters, options) =>
    request(
      { method: "session.events.list", parameters },
      sessionEventsListResultSchema,
      options,
    ),
  listSessions: (parameters, options) =>
    request(
      { method: "session.list", parameters },
      sessionListResultSchema,
      options,
    ),
  observeSessions: (parameters, options) =>
    request(
      { method: "session.observe", parameters },
      sessionObserveResultSchema,
      options,
    ),
  showSession: (parameters, options) =>
    request(
      { method: "session.show", parameters },
      sessionShowResultSchema,
      options,
    ),
});

const makeSessionWaitOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "waitSession"> => ({
  waitSession: (parameters, options) =>
    request(
      { method: "session.wait", parameters },
      sessionWaitResultSchema,
      options,
    ),
});

const makeQueuedTurnOperations = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "editQueuedTurn" | "promoteQueuedTurn"> => ({
  editQueuedTurn: (parameters, options) =>
    request(
      { method: "turn.queue.edit", parameters },
      turnQueueEditResultSchema,
      options,
    ),
  promoteQueuedTurn: (parameters, options) =>
    request(
      { method: "turn.queue.promote", parameters },
      turnQueuePromoteResultSchema,
      options,
    ),
});

const makeTurnQueueOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "cancelTurn" | "editQueuedTurn" | "listTurnQueue" | "promoteQueuedTurn"
> => ({
  ...makeQueuedTurnOperations(request),
  cancelTurn: (parameters, options) =>
    request(
      { method: "turn.cancel", parameters },
      turnCancelResultSchema,
      options,
    ),
  listTurnQueue: (parameters, options) =>
    request(
      { method: "turn.queue.list", parameters },
      turnQueueListResultSchema,
      options,
    ),
});

const makeTurnAttachmentPolicyOperation = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "readTurnAttachment" | "showTurnAttachmentPolicy"
> => ({
  readTurnAttachment: (parameters, options) =>
    request(
      { method: "turn.attachment.read", parameters },
      turnAttachmentReadResultSchema,
      options,
    ),
  showTurnAttachmentPolicy: (parameters, options) =>
    request(
      { method: "turn.attachment.policy", parameters },
      turnAttachmentPolicyResultSchema,
      options,
    ),
});

const makeTurnOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "interruptTurn" | "sendTurn" | "showTurn" | "waitTurns"
> => ({
  interruptTurn: (parameters, options) =>
    request(
      { method: "turn.interrupt", parameters },
      turnInterruptResultSchema,
      options,
    ),
  sendTurn: (parameters, options) =>
    request({ method: "turn.send", parameters }, turnSendResultSchema, options),
  showTurn: (parameters, options) =>
    request({ method: "turn.show", parameters }, turnShowResultSchema, options),
  waitTurns: (parameters, options) =>
    request({ method: "turn.wait", parameters }, turnWaitResultSchema, options),
});

const makeTerminalControllerOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "acquireTerminalController"
  | "releaseTerminalController"
  | "requestTerminalController"
> => ({
  acquireTerminalController: (parameters, options) =>
    request(
      { method: "terminal.controller.acquire", parameters },
      liveTerminalControllerAcquireResultSchema,
      options,
    ),
  releaseTerminalController: (parameters, options) =>
    request(
      { method: "terminal.controller.release", parameters },
      liveTerminalControllerReleaseResultSchema,
      options,
    ),
  requestTerminalController: (parameters, options) =>
    request(
      { method: "terminal.controller.request", parameters },
      liveTerminalControllerRequestResultSchema,
      options,
    ),
});

const makeTerminalMutationOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "closeTerminal" | "resizeTerminal" | "signalTerminal"
> => ({
  closeTerminal: (parameters, options) =>
    request(
      { method: "terminal.session.close", parameters },
      liveTerminalCloseResultSchema,
      options,
    ),
  resizeTerminal: (parameters, options) =>
    request(
      { method: "terminal.session.resize", parameters },
      liveTerminalResizeResultSchema,
      options,
    ),
  signalTerminal: (parameters, options) =>
    request(
      { method: "terminal.session.signal", parameters },
      liveTerminalSignalResultSchema,
      options,
    ),
});

const makeTerminalWriteOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "writeTerminalInput"> => ({
  writeTerminalInput: (parameters, options) =>
    request(
      { method: "terminal.input.write", parameters },
      liveTerminalWriteResultSchema,
      options,
    ),
});

const makeTerminalCreateOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "createTerminal"> => ({
  createTerminal: (parameters, options) =>
    request(
      { method: "terminal.create", parameters },
      terminalCreateResultSchema,
      options,
    ),
});

const makeTerminalQueryOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "listTerminalEvents" | "listTerminals" | "showTerminal"
> => ({
  listTerminalEvents: (parameters, options) =>
    request(
      { method: "terminal.events.list", parameters },
      terminalEventsListResultSchema,
      options,
    ),
  listTerminals: (parameters, options) =>
    request(
      { method: "terminal.list", parameters },
      terminalListResultSchema,
      options,
    ),
  showTerminal: (parameters, options) =>
    request(
      { method: "terminal.show", parameters },
      terminalShowResultSchema,
      options,
    ),
});

const makeTerminalControllerQueryOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "showTerminalControllerRequest"> => ({
  showTerminalControllerRequest: (parameters, options) =>
    request(
      { method: "terminal.controller.request.show", parameters },
      liveTerminalControllerRequestShowResultSchema,
      options,
    ),
});

const makeTerminalReadOperation = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "readTerminal" | "readTerminalScreen" | "waitTerminal"
> => ({
  readTerminal: (parameters, options) =>
    request(
      { method: "terminal.read", parameters },
      terminalReadResultSchema,
      options,
    ),
  readTerminalScreen: (parameters, options) =>
    request(
      { method: "terminal.screen", parameters },
      terminalScreenResultSchema,
      options,
    ),
  waitTerminal: (parameters, options) =>
    request(
      { method: "terminal.wait", parameters },
      terminalWaitResultSchema,
      options,
    ),
});

const makeOrchestrationRunOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "createOrchestrationRun" | "listOrchestrationRuns" | "showOrchestrationRun"
> => ({
  createOrchestrationRun: (parameters, options) =>
    request(
      { method: "run.create", parameters },
      orchestrationRunCreateResultSchema,
      options,
    ),
  listOrchestrationRuns: (parameters, options) =>
    request(
      { method: "run.list", parameters },
      orchestrationRunListResultSchema,
      options,
    ),
  showOrchestrationRun: (parameters, options) =>
    request(
      { method: "run.show", parameters },
      orchestrationRunShowResultSchema,
      options,
    ),
});

const makeOrchestrationTaskOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "listOrchestrationTasks" | "showOrchestrationTask"
> => ({
  listOrchestrationTasks: (parameters, options) =>
    request(
      { method: "run.task.list", parameters },
      orchestrationTaskListResultSchema,
      options,
    ),
  showOrchestrationTask: (parameters, options) =>
    request(
      { method: "run.task.show", parameters },
      orchestrationTaskShowResultSchema,
      options,
    ),
});

const makeOrchestrationInboxOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  "acknowledgeOrchestrationDelivery" | "checkOrchestrationInbox"
> => ({
  acknowledgeOrchestrationDelivery: (parameters, options) =>
    request(
      { method: "run.inbox.ack", parameters },
      orchestrationInboxAckResultSchema,
      options,
    ),
  checkOrchestrationInbox: (parameters, options) =>
    request(
      { method: "run.inbox.check", parameters },
      orchestrationInboxCheckResultSchema,
      options,
    ),
});

const makeOrchestrationQuestionOperations = (
  request: LocalNodeEffectRequester,
): Pick<
  LocalNodeEffectClient,
  | "cancelOrchestrationQuestion"
  | "openOrchestrationQuestion"
  | "replyOrchestrationQuestion"
> => ({
  cancelOrchestrationQuestion: (parameters, options) =>
    request(
      { method: "run.question.cancel", parameters },
      orchestrationQuestionCancelResultSchema,
      options,
    ),
  openOrchestrationQuestion: (parameters, options) =>
    request(
      { method: "run.question.open", parameters },
      orchestrationQuestionOpenResultSchema,
      options,
    ),
  replyOrchestrationQuestion: (parameters, options) =>
    request(
      { method: "run.question.reply", parameters },
      orchestrationQuestionReplyResultSchema,
      options,
    ),
});

const makeOrchestrationSettlementOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "settleOrchestrationDispatchTerminal"> => ({
  settleOrchestrationDispatchTerminal: (parameters, options) =>
    request(
      { method: "run.dispatch.settle-terminal", parameters },
      orchestrationDispatchSettleTerminalResultSchema,
      options,
    ),
});

const makeOrchestrationDispatchShowOperation = (
  request: LocalNodeEffectRequester,
): Pick<LocalNodeEffectClient, "showOrchestrationDispatch"> => ({
  showOrchestrationDispatch: (parameters, options) =>
    request(
      { method: "run.dispatch.show", parameters },
      orchestrationDispatchShowResultSchema,
      options,
    ),
});

const invalidProjectWorkspaceResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Workspace response did not match the request.",
  );
};

const invalidVoicePiRelayResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Pi voice relay response did not match the request.",
  );
};

const makeSessionOperations = (request: LocalNodeEffectRequester) => ({
  ...makeSessionCommandOperations(request),
  ...makeSessionLifecycleOperations(request),
  ...makeSessionQueryOperations(request),
  ...makeSessionWaitOperation(request),
  ...makeSessionMailboxOperations(request),
  ...makeSessionMarksOperations(request),
  ...makeSessionBranchingOperations(request),
  ...makeSessionGitOperations(request),
  ...makeSessionBackgroundOperations(request),
  ...makeSessionNavigationOperations(request),
  ...makeTurnSteerOperations(request),
});

const makeProjectNavigationOperations = (
  request: LocalNodeEffectRequester,
) => ({
  ...makeConnectionOperations(request),
  ...makeProjectWorkspaceOperations(request, invalidProjectWorkspaceResponse),
  ...makeContainerOperations(request),
  ...makePresentationOperations(request),
});

/** Node-owned host resources: provider pools, TCP ports and remote Nodes. */
const makeNodeResourceOperations = (request: LocalNodeEffectRequester) => ({
  ...makePortLeaseOperations(request),
  ...makeRemoteNodeOperations(request),
  ...makeProviderPoolOperations(request),
});

/** Control operations a person confirms. */
const makeOperatorControlOperations = (request: LocalNodeEffectRequester) => ({
  ...makeAgentPermissionOperations(request),
  ...makeApprovalOperations(request),
  ...makeProjectGuardOperations(request),
  ...makeProjectKnowledgeOperations(request),
  ...makeProjectPageOperations(request),
  ...makeHoldOperations(request),
  ...makeInboxOperations(request),
  ...makeDiscoveryOperations(request),
  ...makeTeamWorkspaceOperations(request),
  ...makeAgentsOperations(request),
  ...makeRoutineOperations(request),
  ...makeWebhooksOperations(request),
  ...makeMcpServersOperations(request),
  ...makeProjectLinksOperations(request),
  ...makePairingOperations(request),
  ...makePrincipalOperations(request),
  ...makeGithubOperations(request),
  ...makeBoardOperations(request),
  ...makeGoalOperations(request),
  ...makeTriggerOperations(request),
  ...makeReachOperations(request),
  ...makeNodeSnapshotOperations(request),
  ...makeNodeUpdateOperations(request),
  ...makeSkillsSyncOperations(request),
  ...makeSecretOperations(request),
});

/** Run records, their mailbox, questions and dispatch settlement. */
const makeOrchestrationOperations = (request: LocalNodeEffectRequester) => ({
  ...makeRunLedgerOperations(request),
  ...makeOrchestrationInboxOperations(request),
  ...makeOrchestrationQuestionOperations(request),
  ...makeOrchestrationRunOperations(request),
  ...makeOrchestrationTaskOperations(request),
  ...makeOrchestrationDispatchShowOperation(request),
  ...makeOrchestrationSettlementOperation(request),
});

// Operation composition keeps the public client surface mechanically auditable.
export const makeLocalNodeEffectClient = (
  request: LocalNodeEffectRequester,
): LocalNodeEffectClient => ({
  ...makeExecutionOperations(request),
  ...makeExecutionRelocationOperations(request),
  ...makeIntegrationAuthorizationOperations(request),
  ...makeInteractionOperations(request),
  ...makeInvocationContextOperations(request),
  ...makeLifecycleOperations(request),
  ...makeOrchestrationOperations(request),
  ...makeProjectNavigationOperations(request),
  ...makeNodeResourceOperations(request),
  ...makeReceiptOperations(request),
  ...makeRuntimeOperations(request),
  ...makeSessionOperations(request),
  ...makeOperatorControlOperations(request),
  ...makeTerminalControllerOperations(request),
  ...makeTerminalControllerQueryOperation(request),
  ...makeTerminalCreateOperation(request),
  ...makeTerminalMutationOperations(request),
  ...makeTerminalQueryOperations(request),
  ...makeTerminalReadOperation(request),
  ...makeTerminalWriteOperation(request),
  ...makeTurnOperations(request),
  ...makeTurnAttachmentPolicyOperation(request),
  ...makeTurnQueueOperations(request),
  ...makeVoicePiRelayOperations(request, invalidVoicePiRelayResponse),
  ...makeVoiceManagedTurnOperations(request),
  ...makeCallOperation(request),
});

/** The Effect client over a caller's Promise transport, for Effect programs and their tests. */
export const createLocalNodeEffectClient = (
  transport: MaiaTransport,
): LocalNodeEffectClient =>
  makeLocalNodeEffectClient(
    makeLocalNodeEffectRequester(fromPromiseTransport(transport)),
  );
