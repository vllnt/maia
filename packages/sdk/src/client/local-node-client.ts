import {
  type ExecutionCatalogGetParameters,
  type ExecutionCatalogGetResult,
  executionCatalogGetResultSchema,
  type InstalledHarnessListParameters,
  type InstalledHarnessListResult,
  installedHarnessListResultSchema,
  type IntegrationApplyClaudeCodeParameters,
  type IntegrationApplyClaudeCodeResult,
  integrationApplyClaudeCodeResultSchema,
  type IntegrationApplyCodexParameters,
  type IntegrationApplyCodexResult,
  integrationApplyCodexResultSchema,
  type IntegrationApplyPiRpcParameters,
  type IntegrationApplyPiRpcResult,
  integrationApplyPiRpcResultSchema,
  type IntegrationPlanClaudeCodeParameters,
  type IntegrationPlanClaudeCodeResult,
  integrationPlanClaudeCodeResultSchema,
  type IntegrationPlanCodexParameters,
  type IntegrationPlanCodexResult,
  integrationPlanCodexResultSchema,
  type IntegrationPlanPiRpcParameters,
  type IntegrationPlanPiRpcResult,
  integrationPlanPiRpcResultSchema,
  type IntegrationRemoveClaudeCodeParameters,
  type IntegrationRemoveClaudeCodeResult,
  integrationRemoveClaudeCodeResultSchema,
  type IntegrationRemoveCodexParameters,
  type IntegrationRemoveCodexResult,
  integrationRemoveCodexResultSchema,
  type IntegrationRemovePiRpcParameters,
  type IntegrationRemovePiRpcResult,
  integrationRemovePiRpcResultSchema,
  type IntegrationStatusClaudeCodeParameters,
  type IntegrationStatusClaudeCodeResult,
  integrationStatusClaudeCodeResultSchema,
  type IntegrationStatusCodexParameters,
  type IntegrationStatusCodexResult,
  integrationStatusCodexResultSchema,
  type IntegrationStatusPiRpcParameters,
  type IntegrationStatusPiRpcResult,
  integrationStatusPiRpcResultSchema,
  type InvocationContextShowParameters,
  type InvocationContextShowResult,
  invocationContextShowResultSchema,
  type LiveTerminalCloseParameters,
  type LiveTerminalCloseResult,
  liveTerminalCloseResultSchema,
  type LiveTerminalControllerAcquireParameters,
  type LiveTerminalControllerAcquireResult,
  liveTerminalControllerAcquireResultSchema,
  type LiveTerminalControllerReleaseParameters,
  type LiveTerminalControllerReleaseResult,
  liveTerminalControllerReleaseResultSchema,
  type LiveTerminalControllerRequestParameters,
  type LiveTerminalControllerRequestResult,
  liveTerminalControllerRequestResultSchema,
  type LiveTerminalControllerRequestShowParameters,
  type LiveTerminalControllerRequestShowResult,
  liveTerminalControllerRequestShowResultSchema,
  type LiveTerminalResizeParameters,
  type LiveTerminalResizeResult,
  liveTerminalResizeResultSchema,
  type LiveTerminalSignalParameters,
  type LiveTerminalSignalResult,
  liveTerminalSignalResultSchema,
  type LiveTerminalWriteParameters,
  type LiveTerminalWriteResult,
  liveTerminalWriteResultSchema,
  type LocalNodeShutdownResult,
  localNodeShutdownResultSchema,
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
  type MonitorBootstrapCreateResult,
  monitorBootstrapCreateResultSchema,
  type OrchestrationDispatchSettleTerminalParameters,
  type OrchestrationDispatchSettleTerminalResult,
  orchestrationDispatchSettleTerminalResultSchema,
  type OrchestrationDispatchShowParameters,
  type OrchestrationDispatchShowResult,
  orchestrationDispatchShowResultSchema,
  type OrchestrationInboxAckParameters,
  type OrchestrationInboxAckResult,
  orchestrationInboxAckResultSchema,
  type OrchestrationInboxCheckParameters,
  type OrchestrationInboxCheckResult,
  orchestrationInboxCheckResultSchema,
  type OrchestrationQuestionCancelParameters,
  type OrchestrationQuestionCancelResult,
  orchestrationQuestionCancelResultSchema,
  type OrchestrationQuestionOpenParameters,
  type OrchestrationQuestionOpenResult,
  orchestrationQuestionOpenResultSchema,
  type OrchestrationQuestionReplyParameters,
  type OrchestrationQuestionReplyResult,
  orchestrationQuestionReplyResultSchema,
  type OrchestrationRunCreateParameters,
  type OrchestrationRunCreateResult,
  orchestrationRunCreateResultSchema,
  type OrchestrationRunListParameters,
  type OrchestrationRunListResult,
  orchestrationRunListResultSchema,
  type OrchestrationRunShowParameters,
  type OrchestrationRunShowResult,
  orchestrationRunShowResultSchema,
  type OrchestrationTaskListParameters,
  type OrchestrationTaskListResult,
  orchestrationTaskListResultSchema,
  type OrchestrationTaskShowParameters,
  type OrchestrationTaskShowResult,
  orchestrationTaskShowResultSchema,
  type ReceiptGetParameters,
  type ReceiptGetResult,
  receiptGetResultSchema,
  type ReceiptListParameters,
  type ReceiptListResult,
  receiptListResultSchema,
  type RuntimeProbeParameters,
  type RuntimeProbeResult,
  runtimeProbeResultSchema,
  type SessionCreateParameters,
  type SessionCreateResult,
  sessionCreateResultSchema,
  type SessionEventsListParameters,
  type SessionEventsListResult,
  sessionEventsListResultSchema,
  type SessionListParameters,
  type SessionListResult,
  sessionListResultSchema,
  type SessionObserveParameters,
  type SessionObserveResult,
  sessionObserveResultSchema,
  type SessionResumeParameters,
  type SessionResumeResult,
  sessionResumeResultSchema,
  type SessionShowParameters,
  type SessionShowResult,
  sessionShowResultSchema,
  type SessionSpawnParameters,
  type SessionSpawnResult,
  sessionSpawnResultSchema,
  type SessionStartParameters,
  type SessionStartResult,
  sessionStartResultSchema,
  type SessionStopParameters,
  type SessionStopResult,
  sessionStopResultSchema,
  type TerminalCreateParameters,
  type TerminalCreateResult,
  terminalCreateResultSchema,
  type TerminalEventsListParameters,
  type TerminalEventsListResult,
  terminalEventsListResultSchema,
  type TerminalListParameters,
  type TerminalListResult,
  terminalListResultSchema,
  type TerminalReadParameters,
  type TerminalReadResult,
  terminalReadResultSchema,
  type TerminalShowParameters,
  type TerminalShowResult,
  terminalShowResultSchema,
  type TurnInterruptParameters,
  type TurnInterruptResult,
  turnInterruptResultSchema,
  type TurnSendParameters,
  type TurnSendResult,
  turnSendResultSchema,
  type TurnShowParameters,
  type TurnShowResult,
  turnShowResultSchema,
  type TurnWaitParameters,
  type TurnWaitResult,
  turnWaitResultSchema,
  type WorkspaceExecutionConfigureParameters,
  type WorkspaceExecutionConfigureResult,
  workspaceExecutionConfigureResultSchema,
  type WorkspaceExecutionShowParameters,
  type WorkspaceExecutionShowResult,
  workspaceExecutionShowResultSchema,
} from "@maiaos/protocol";
import {
  type ExecutionCommandRunParameters,
  type ExecutionCommandRunResult,
  executionCommandRunResultSchema,
  type ExecutionFileReadParameters,
  type ExecutionFileReadResult,
  executionFileReadResultSchema,
  type ExecutionPlacementCreateParameters,
  type ExecutionPlacementCreateResult,
  executionPlacementCreateResultSchema,
  type ExecutionPlacementShowParameters,
  type ExecutionPlacementShowResult,
  executionPlacementShowResultSchema,
  type ExecutionWorktreeCheckpointCreateParameters,
  type ExecutionWorktreeCheckpointCreateResult,
  executionWorktreeCheckpointCreateResultSchema,
  type ExecutionWorktreeCheckpointShowParameters,
  type ExecutionWorktreeCheckpointShowResult,
  executionWorktreeCheckpointShowResultSchema,
  type ExecutionWorktreeCreateParameters,
  type ExecutionWorktreeCreateResult,
  executionWorktreeCreateResultSchema,
  type ExecutionWorktreeImportParameters,
  type ExecutionWorktreeImportResult,
  executionWorktreeImportResultSchema,
  type ExecutionWorktreeReconcileParameters,
  type ExecutionWorktreeReconcileResult,
  executionWorktreeReconcileResultSchema,
  type ExecutionWorktreeRemoveApplyParameters,
  type ExecutionWorktreeRemoveApplyResult,
  executionWorktreeRemoveApplyResultSchema,
  type ExecutionWorktreeRemovePlanParameters,
  type ExecutionWorktreeRemovePlanResult,
  executionWorktreeRemovePlanResultSchema,
  type ExecutionWorktreeStatusParameters,
  type ExecutionWorktreeStatusResult,
  executionWorktreeStatusResultSchema,
} from "@maiaos/protocol/execution-candidate";

import {
  type AgentPermissionClient,
  makeAgentPermissionClient,
} from "../agent-permission/index.js";
import {
  type ConnectionClient,
  makeConnectionClient,
} from "../connection/index.js";
import {
  type ContainerClient,
  makeContainerClient,
} from "../container/index.js";
import {
  type ExecutionRelocationClient,
  makeExecutionRelocationClient,
} from "../execution/index.js";
import { type HoldClient, makeHoldClient } from "../hold/index.js";
import {
  type InteractionClient,
  makeInteractionClient,
} from "../interaction/index.js";
import {
  makePortLeaseClient,
  type PortLeaseClient,
} from "../port-lease/index.js";
import {
  makePresentationClient,
  type PresentationClient,
} from "../presentation/index.js";
import {
  makeProjectWorkspaceClient,
  type ProjectWorkspaceClient,
} from "../project-workspace/index.js";
import {
  makeProviderPoolClient,
  type ProviderPoolClient,
} from "../provider-pool/index.js";
import {
  createMaiaClient,
  type LocalNodeRequester,
  type LocalNodeRequestOptions,
  MaiaClientError,
  type MaiaTransport,
  makeLocalNodeRequester,
} from "../request/index.js";
import {
  makeSessionMailboxClient,
  type SessionMailboxClient,
} from "../session/index.js";
import {
  makeVoiceManagedTurnClient,
  makeVoicePiRelayClient,
  type VoiceManagedTurnClient,
  type VoicePiRelayClient,
} from "../voice/index.js";

export type LocalNodeClient = ExecutionRelocationClient &
  ProjectWorkspaceClient &
  ProviderPoolClient &
  AgentPermissionClient &
  PresentationClient &
  ConnectionClient &
  ContainerClient &
  HoldClient &
  InteractionClient &
  PortLeaseClient &
  SessionMailboxClient &
  VoicePiRelayClient &
  VoiceManagedTurnClient & {
    readonly acknowledgeOrchestrationDelivery: (
      parameters: OrchestrationInboxAckParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationInboxAckResult>;
    readonly acquireTerminalController: (
      parameters: LiveTerminalControllerAcquireParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerAcquireResult>;
    readonly applyClaudeCodeIntegration: (
      parameters: IntegrationApplyClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyClaudeCodeResult>;
    readonly applyCodexIntegration: (
      parameters: IntegrationApplyCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyCodexResult>;
    readonly applyPiRpcIntegration: (
      parameters: IntegrationApplyPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyPiRpcResult>;
    readonly cancelOrchestrationQuestion: (
      parameters: OrchestrationQuestionCancelParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionCancelResult>;
    readonly checkOrchestrationInbox: (
      parameters: OrchestrationInboxCheckParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationInboxCheckResult>;
    readonly closeTerminal: (
      parameters: LiveTerminalCloseParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalCloseResult>;
    readonly configureWorkspaceExecution: (
      parameters: WorkspaceExecutionConfigureParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceExecutionConfigureResult>;
    readonly createExecutionCheckpoint: (
      parameters: ExecutionWorktreeCheckpointCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCheckpointCreateResult>;
    readonly createExecutionPlacement: (
      parameters: ExecutionPlacementCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionPlacementCreateResult>;
    readonly createExecutionWorktree: (
      parameters: ExecutionWorktreeCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCreateResult>;
    readonly createMonitorBootstrap: (
      options: LocalNodeRequestOptions,
    ) => Promise<MonitorBootstrapCreateResult>;
    readonly createOrchestrationRun: (
      parameters: OrchestrationRunCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunCreateResult>;
    readonly createSession: (
      parameters: SessionCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionCreateResult>;
    readonly createTerminal: (
      parameters: TerminalCreateParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalCreateResult>;
    readonly getReceipt: (
      parameters: ReceiptGetParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ReceiptGetResult>;
    readonly importExecutionWorktree: (
      parameters: ExecutionWorktreeImportParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeImportResult>;
    readonly interruptTurn: (
      parameters: TurnInterruptParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnInterruptResult>;
    readonly listInstalledHarnesses: (
      parameters: InstalledHarnessListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<InstalledHarnessListResult>;
    readonly listOrchestrationRuns: (
      parameters: OrchestrationRunListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunListResult>;
    readonly listOrchestrationTasks: (
      parameters: OrchestrationTaskListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationTaskListResult>;
    readonly listReceipts: (
      parameters: ReceiptListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ReceiptListResult>;
    readonly listSessionEvents: (
      parameters: SessionEventsListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionEventsListResult>;
    readonly listSessions: (
      parameters: SessionListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionListResult>;
    readonly listTerminalEvents: (
      parameters: TerminalEventsListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalEventsListResult>;
    readonly listTerminals: (
      parameters: TerminalListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalListResult>;
    readonly observeSessions: (
      parameters: SessionObserveParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionObserveResult>;
    readonly openOrchestrationQuestion: (
      parameters: OrchestrationQuestionOpenParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionOpenResult>;
    readonly planClaudeCodeIntegration: (
      parameters: IntegrationPlanClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanClaudeCodeResult>;
    readonly planCodexIntegration: (
      parameters: IntegrationPlanCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanCodexResult>;
    readonly planExecutionWorktreeRemove: (
      parameters: ExecutionWorktreeRemovePlanParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeRemovePlanResult>;
    readonly planPiRpcIntegration: (
      parameters: IntegrationPlanPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationPlanPiRpcResult>;
    readonly probeRuntime: (
      parameters: RuntimeProbeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<RuntimeProbeResult>;
    readonly readExecutionCatalog: (
      parameters: ExecutionCatalogGetParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionCatalogGetResult>;
    readonly readExecutionFile: (
      parameters: ExecutionFileReadParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionFileReadResult>;
    readonly readTerminal: (
      parameters: TerminalReadParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalReadResult>;
    readonly reconcileExecutionWorktree: (
      parameters: ExecutionWorktreeReconcileParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeReconcileResult>;
    readonly releaseTerminalController: (
      parameters: LiveTerminalControllerReleaseParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerReleaseResult>;
    readonly removeClaudeCodeIntegration: (
      parameters: IntegrationRemoveClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveClaudeCodeResult>;
    readonly removeCodexIntegration: (
      parameters: IntegrationRemoveCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemoveCodexResult>;
    readonly removeExecutionWorktree: (
      parameters: ExecutionWorktreeRemoveApplyParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeRemoveApplyResult>;
    readonly removePiRpcIntegration: (
      parameters: IntegrationRemovePiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationRemovePiRpcResult>;
    readonly replyOrchestrationQuestion: (
      parameters: OrchestrationQuestionReplyParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionReplyResult>;
    readonly requestTerminalController: (
      parameters: LiveTerminalControllerRequestParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerRequestResult>;
    readonly resizeTerminal: (
      parameters: LiveTerminalResizeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalResizeResult>;
    readonly resumeSession: (
      parameters: SessionResumeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionResumeResult>;
    readonly runExecutionCommand: (
      parameters: ExecutionCommandRunParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionCommandRunResult>;
    readonly sendTurn: (
      parameters: TurnSendParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnSendResult>;
    readonly settleOrchestrationDispatchTerminal: (
      parameters: OrchestrationDispatchSettleTerminalParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationDispatchSettleTerminalResult>;
    readonly showCurrentContext: (
      parameters: InvocationContextShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<InvocationContextShowResult>;
    readonly showExecutionCheckpoint: (
      parameters: ExecutionWorktreeCheckpointShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeCheckpointShowResult>;
    readonly showExecutionPlacement: (
      parameters: ExecutionPlacementShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionPlacementShowResult>;
    readonly showExecutionWorktreeStatus: (
      parameters: ExecutionWorktreeStatusParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionWorktreeStatusResult>;
    readonly showOrchestrationDispatch: (
      parameters: OrchestrationDispatchShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationDispatchShowResult>;
    readonly showOrchestrationRun: (
      parameters: OrchestrationRunShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationRunShowResult>;
    readonly showOrchestrationTask: (
      parameters: OrchestrationTaskShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationTaskShowResult>;
    readonly showSession: (
      parameters: SessionShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionShowResult>;
    readonly showTerminal: (
      parameters: TerminalShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TerminalShowResult>;
    readonly showTerminalControllerRequest: (
      parameters: LiveTerminalControllerRequestShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerRequestShowResult>;
    readonly showTurn: (
      parameters: TurnShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnShowResult>;
    readonly showWorkspaceExecution: (
      parameters: WorkspaceExecutionShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceExecutionShowResult>;
    readonly shutdown: (
      options: LocalNodeRequestOptions,
    ) => Promise<LocalNodeShutdownResult>;
    readonly signalTerminal: (
      parameters: LiveTerminalSignalParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalSignalResult>;
    readonly spawnSession: (
      parameters: SessionSpawnParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionSpawnResult>;
    readonly startSession: (
      parameters: SessionStartParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionStartResult>;
    readonly status: (
      options: LocalNodeRequestOptions,
    ) => Promise<LocalNodeStatusResult>;
    readonly statusClaudeCodeIntegration: (
      parameters: IntegrationStatusClaudeCodeParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusClaudeCodeResult>;
    readonly statusCodexIntegration: (
      parameters: IntegrationStatusCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusCodexResult>;
    readonly statusPiRpcIntegration: (
      parameters: IntegrationStatusPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusPiRpcResult>;
    readonly stopSession: (
      parameters: SessionStopParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionStopResult>;
    readonly waitTurns: (
      parameters: TurnWaitParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<TurnWaitResult>;
    readonly writeTerminalInput: (
      parameters: LiveTerminalWriteParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalWriteResult>;
  };

const makeInvocationContextOperations = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "showCurrentContext"> => ({
  showCurrentContext: (parameters, options) =>
    request(
      { method: "context.show", parameters },
      invocationContextShowResultSchema,
      options,
    ),
});

const makeLifecycleOperations = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "createMonitorBootstrap" | "shutdown" | "status"> => ({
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
  status: (options) =>
    request(
      { method: "node.status", parameters: {} },
      localNodeStatusResultSchema,
      options,
    ),
});

const makeExecutionCatalogOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
): TResult => {
  if (placementOwnerMatches(result, expected)) return result;
  throw new MaiaClientError(
    "invalid_response",
    "The execution placement response owner did not match the request.",
  );
};

const requireCreatedPlacement = (
  result: ExecutionPlacementCreateResult,
  parameters: ExecutionPlacementCreateParameters,
): ExecutionPlacementCreateResult => {
  const owner =
    "sessionId" in parameters
      ? ({ kind: "session", ownerId: parameters.sessionId } as const)
      : ({ kind: "attempt", ownerId: parameters.attemptId } as const);
  requirePlacementOwner(result, owner);
  const placement = result.placement;
  const ownerRevisionMatches =
    "sessionId" in parameters
      ? placement.kind === "session" &&
        placement.sessionRevision === parameters.expectedSessionRevision
      : placement.kind === "attempt" &&
        placement.attemptRevision === parameters.expectedAttemptRevision;
  if (
    ownerRevisionMatches &&
    placement.instanceId === parameters.instanceId &&
    placement.instanceRevision === parameters.expectedInstanceRevision &&
    placement.workspaceRevision === parameters.expectedWorkspaceRevision
  )
    return result;
  throw new MaiaClientError(
    "invalid_response",
    "The execution placement response snapshots did not match the request.",
  );
};

const makeExecutionPlacementOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "createExecutionPlacement" | "showExecutionPlacement"
> => ({
  createExecutionPlacement: async (parameters, options) =>
    requireCreatedPlacement(
      await request(
        { method: "execution.placement.create", parameters },
        executionPlacementCreateResultSchema,
        options,
      ),
      parameters,
    ),
  showExecutionPlacement: async (parameters, options) =>
    requirePlacementOwner(
      await request(
        { method: "execution.placement.show", parameters },
        executionPlacementShowResultSchema,
        options,
      ),
      parameters,
    ),
});

const makeExecutionCommandOperations = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "readExecutionFile" | "runExecutionCommand"> => ({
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

const invalidWorktreeResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The execution worktree response did not match the request.",
  );
};

const requireWorktreeMutation = <
  TResult extends ExecutionWorktreeCreateResult | ExecutionWorktreeImportResult,
>(
  result: TResult,
  parameters:
    ExecutionWorktreeCreateParameters | ExecutionWorktreeImportParameters,
): TResult =>
  result.operation.commandId === parameters.commandId &&
  result.operation.repositoryId === parameters.repositoryId
    ? result
    : invalidWorktreeResponse();

const requestExecutionWorktreeReconcile = async (
  request: LocalNodeRequester,
  parameters: ExecutionWorktreeReconcileParameters,
  options: LocalNodeRequestOptions,
) => {
  const result = await request(
    { method: "execution.worktree.reconcile", parameters },
    executionWorktreeReconcileResultSchema,
    options,
  );
  return result.operation.id === parameters.operationId &&
    result.receipt.commandId === parameters.commandId
    ? result
    : invalidWorktreeResponse();
};

const requestExecutionWorktreeRemove = async (
  request: LocalNodeRequester,
  parameters: ExecutionWorktreeRemoveApplyParameters,
  options: LocalNodeRequestOptions,
) => {
  const result = await request(
    { method: "execution.worktree.remove.apply", parameters },
    executionWorktreeRemoveApplyResultSchema,
    options,
  );
  return result.operation.workspaceId === parameters.workspaceId &&
    result.receipt.commandId === parameters.commandId
    ? result
    : invalidWorktreeResponse();
};

const makeExecutionWorktreeCreation = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "createExecutionWorktree" | "importExecutionWorktree"
> => ({
  createExecutionWorktree: async (parameters, options) =>
    requireWorktreeMutation(
      await request(
        { method: "execution.worktree.create", parameters },
        executionWorktreeCreateResultSchema,
        options,
      ),
      parameters,
    ),
  importExecutionWorktree: async (parameters, options) =>
    requireWorktreeMutation(
      await request(
        { method: "execution.worktree.import", parameters },
        executionWorktreeImportResultSchema,
        options,
      ),
      parameters,
    ),
});

const makeExecutionWorktreeSettlement = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "reconcileExecutionWorktree" | "removeExecutionWorktree"
> => ({
  reconcileExecutionWorktree: (parameters, options) =>
    requestExecutionWorktreeReconcile(request, parameters, options),
  removeExecutionWorktree: (parameters, options) =>
    requestExecutionWorktreeRemove(request, parameters, options),
});

const requireRequestedId = <TResult>(
  result: TResult,
  actual: string,
  expected: string,
): TResult => (actual === expected ? result : invalidWorktreeResponse());

const requestExecutionWorktreeStatus = async (
  request: LocalNodeRequester,
  parameters: ExecutionWorktreeStatusParameters,
  options: LocalNodeRequestOptions,
) => {
  const result = await request(
    { method: "execution.worktree.status", parameters },
    executionWorktreeStatusResultSchema,
    options,
  );
  return requireRequestedId(
    result,
    result.workspace.id,
    parameters.workspaceId,
  );
};

const makeExecutionWorktreeReads = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "planExecutionWorktreeRemove" | "showExecutionWorktreeStatus"
> => ({
  planExecutionWorktreeRemove: async (parameters, options) => {
    const result = await request(
      { method: "execution.worktree.remove.plan", parameters },
      executionWorktreeRemovePlanResultSchema,
      options,
    );
    return requireRequestedId(
      result,
      result.plan.workspaceId,
      parameters.workspaceId,
    );
  },
  showExecutionWorktreeStatus: (parameters, options) =>
    requestExecutionWorktreeStatus(request, parameters, options),
});

const makeExecutionCheckpointRead = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "showExecutionCheckpoint"> => ({
  showExecutionCheckpoint: async (parameters, options) => {
    const result = await request(
      { method: "execution.checkpoint.show", parameters },
      executionWorktreeCheckpointShowResultSchema,
      options,
    );
    return requireRequestedId(
      result,
      result.checkpoint.id,
      parameters.checkpointId,
    );
  },
});

const makeExecutionCheckpointMutation = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "createExecutionCheckpoint"> => ({
  createExecutionCheckpoint: async (parameters, options) => {
    const result = await request(
      { method: "execution.checkpoint.create", parameters },
      executionWorktreeCheckpointCreateResultSchema,
      options,
    );
    return result.operation.commandId === parameters.commandId &&
      result.operation.instanceId === parameters.instanceId
      ? result
      : invalidWorktreeResponse();
  },
});

const makeExecutionOperations = (request: LocalNodeRequester) => ({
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
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "getReceipt" | "listReceipts"> => ({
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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

const makeIntegrationAuthorizationOperations = (
  request: LocalNodeRequester,
) => ({
  ...makeIntegrationAuthorizationApplyOperations(request),
  ...makeIntegrationAuthorizationPlanOperations(request),
  ...makeIntegrationAuthorizationRemoveOperations(request),
  ...makeIntegrationAuthorizationStatusOperations(request),
});

const makeRuntimeOperations = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "listInstalledHarnesses" | "probeRuntime"> => ({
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
  LocalNodeClient,
  "createSession" | "spawnSession" | "startSession"
>;

const makeSessionCommandOperations = (
  request: LocalNodeRequester,
): SessionCommandOperations => ({
  createSession: (parameters, options) =>
    request(
      { method: "session.create", parameters },
      sessionCreateResultSchema,
      options,
    ),
  spawnSession: (parameters, options) =>
    request(
      { method: "session.spawn", parameters },
      sessionSpawnResultSchema,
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
  LocalNodeClient,
  "resumeSession" | "stopSession"
>;

const makeSessionLifecycleOperations = (
  request: LocalNodeRequester,
): SessionLifecycleOperations => ({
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
  LocalNodeClient,
  "listSessionEvents" | "listSessions" | "observeSessions" | "showSession"
>;

const makeSessionQueryOperations = (
  request: LocalNodeRequester,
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

const makeTurnOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "writeTerminalInput"> => ({
  writeTerminalInput: (parameters, options) =>
    request(
      { method: "terminal.input.write", parameters },
      liveTerminalWriteResultSchema,
      options,
    ),
});

const makeTerminalCreateOperation = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "createTerminal"> => ({
  createTerminal: (parameters, options) =>
    request(
      { method: "terminal.create", parameters },
      terminalCreateResultSchema,
      options,
    ),
});

const makeTerminalQueryOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "showTerminalControllerRequest"> => ({
  showTerminalControllerRequest: (parameters, options) =>
    request(
      { method: "terminal.controller.request.show", parameters },
      liveTerminalControllerRequestShowResultSchema,
      options,
    ),
});

const makeTerminalReadOperation = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "readTerminal"> => ({
  readTerminal: (parameters, options) =>
    request(
      { method: "terminal.read", parameters },
      terminalReadResultSchema,
      options,
    ),
});

const makeOrchestrationRunOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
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
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "settleOrchestrationDispatchTerminal"> => ({
  settleOrchestrationDispatchTerminal: (parameters, options) =>
    request(
      { method: "run.dispatch.settle-terminal", parameters },
      orchestrationDispatchSettleTerminalResultSchema,
      options,
    ),
});

const makeOrchestrationDispatchShowOperation = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "showOrchestrationDispatch"> => ({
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

const makeSessionOperations = (request: LocalNodeRequester) => ({
  ...makeSessionCommandOperations(request),
  ...makeSessionLifecycleOperations(request),
  ...makeSessionQueryOperations(request),
  ...makeSessionMailboxClient(request),
});

const makeProjectNavigationOperations = (request: LocalNodeRequester) => ({
  ...makeConnectionClient(request),
  ...makeProjectWorkspaceClient(request, invalidProjectWorkspaceResponse),
  ...makeContainerClient(request),
  ...makePresentationClient(request),
});

/** Node-owned host resources a client borrows: provider pools and TCP ports. */
const makeNodeResourceOperations = (request: LocalNodeRequester) => ({
  ...makePortLeaseClient(request),
  ...makeProviderPoolClient(request),
});

/** Control operations a person confirms. */
const makeOperatorControlOperations = (request: LocalNodeRequester) => ({
  ...makeAgentPermissionClient(request),
  ...makeHoldClient(request),
});

// Operation composition keeps the public client surface mechanically auditable.
const makeLocalNodeClient = (request: LocalNodeRequester): LocalNodeClient => ({
  ...makeExecutionOperations(request),
  ...makeExecutionRelocationClient(request),
  ...makeIntegrationAuthorizationOperations(request),
  ...makeInteractionClient(request),
  ...makeInvocationContextOperations(request),
  ...makeLifecycleOperations(request),
  ...makeOrchestrationInboxOperations(request),
  ...makeOrchestrationQuestionOperations(request),
  ...makeOrchestrationRunOperations(request),
  ...makeOrchestrationTaskOperations(request),
  ...makeOrchestrationDispatchShowOperation(request),
  ...makeOrchestrationSettlementOperation(request),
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
  ...makeVoicePiRelayClient(request, invalidVoicePiRelayResponse),
  ...makeVoiceManagedTurnClient(request),
});

export const createLocalNodeClient = (
  transport: MaiaTransport,
): LocalNodeClient =>
  makeLocalNodeClient(makeLocalNodeRequester(createMaiaClient(transport)));
