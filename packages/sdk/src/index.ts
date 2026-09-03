import {
  type ExecutionCatalogGetParameters,
  type ExecutionCatalogGetResult,
  executionCatalogGetResultSchema,
  type InstalledHarnessListParameters,
  type InstalledHarnessListResult,
  installedHarnessListResultSchema,
  type IntegrationApplyCodexParameters,
  type IntegrationApplyCodexResult,
  integrationApplyCodexResultSchema,
  type IntegrationApplyPiRpcParameters,
  type IntegrationApplyPiRpcResult,
  integrationApplyPiRpcResultSchema,
  type IntegrationPlanCodexParameters,
  type IntegrationPlanCodexResult,
  integrationPlanCodexResultSchema,
  type IntegrationPlanPiRpcParameters,
  type IntegrationPlanPiRpcResult,
  integrationPlanPiRpcResultSchema,
  type IntegrationRemoveCodexParameters,
  type IntegrationRemoveCodexResult,
  integrationRemoveCodexResultSchema,
  type IntegrationRemovePiRpcParameters,
  type IntegrationRemovePiRpcResult,
  integrationRemovePiRpcResultSchema,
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
  type LocalNodeOperationErrorCode,
  localNodeOperationErrorCodeSchema,
  localNodeRequestPayloadSchema,
  type LocalNodeShutdownResult,
  localNodeShutdownResultSchema,
  type LocalNodeStatusResult,
  localNodeStatusResultSchema,
  MAIA_PROTOCOL_VERSION,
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
  type ProjectListParameters,
  type ProjectListResult,
  projectListResultSchema,
  type ProjectRegisterParameters,
  type ProjectRegisterResult,
  projectRegisterResultSchema,
  type ProjectShowParameters,
  type ProjectShowResult,
  projectShowResultSchema,
  type ProtocolError,
  protocolErrorEnvelopeSchema,
  type ProtocolRequestEnvelope,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
  type ReceiptGetParameters,
  type ReceiptGetResult,
  receiptGetResultSchema,
  type ReceiptListParameters,
  type ReceiptListResult,
  receiptListResultSchema,
  type RuntimeParser,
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
  type SessionShowParameters,
  type SessionShowResult,
  sessionShowResultSchema,
  type SessionStartParameters,
  type SessionStartResult,
  sessionStartResultSchema,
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
  type VoicePiRelayParameters,
  type VoicePiRelayPreviewParameters,
  type VoicePiRelayPreviewResult,
  voicePiRelayPreviewResultSchema,
  type VoicePiRelayReconcileParameters,
  type VoicePiRelayReconcileResult,
  voicePiRelayReconcileResultSchema,
  type VoicePiRelayResult,
  voicePiRelayResultSchema,
  type WorkspaceContextShowParameters,
  type WorkspaceContextShowResult,
  workspaceContextShowResultSchema,
  type WorkspaceExecutionConfigureParameters,
  type WorkspaceExecutionConfigureResult,
  workspaceExecutionConfigureResultSchema,
  type WorkspaceExecutionShowParameters,
  type WorkspaceExecutionShowResult,
  workspaceExecutionShowResultSchema,
  type WorkspaceListParameters,
  type WorkspaceListResult,
  workspaceListResultSchema,
  type WorkspaceMembershipAttachParameters,
  type WorkspaceMembershipAttachResult,
  workspaceMembershipAttachResultSchema,
  type WorkspaceRepositoryAttachParameters,
  type WorkspaceRepositoryAttachResult,
  workspaceRepositoryAttachResultSchema,
  type WorkspaceSelectParameters,
  type WorkspaceSelectResult,
  workspaceSelectResultSchema,
  type WorkspaceShowParameters,
  type WorkspaceShowResult,
  workspaceShowResultSchema,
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
  type ExecutionRelocationClient,
  makeExecutionRelocationClient,
} from "./execution-relocation.js";
import {
  makeProviderPoolClient,
  type ProviderPoolClient,
} from "./provider-pool.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";
import {
  makeSessionMailboxClient,
  type SessionMailboxClient,
} from "./session-mailbox.js";

export type {
  CapabilityDescriptor,
  ExecutionCatalogGetParameters,
  ExecutionCatalogGetResult,
  ExecutionProfile,
  ExecutionProviderDescriptor,
  InstalledHarnessListParameters,
  InstalledHarnessListResult,
  IntegrationApplyCodexParameters,
  IntegrationApplyCodexResult,
  IntegrationApplyPiRpcParameters,
  IntegrationApplyPiRpcResult,
  IntegrationAuthorization,
  IntegrationAuthorizationStatusItem,
  IntegrationPlanCodexParameters,
  IntegrationPlanCodexResult,
  IntegrationPlanPiRpcParameters,
  IntegrationPlanPiRpcResult,
  IntegrationRemoveCodexParameters,
  IntegrationRemoveCodexResult,
  IntegrationRemovePiRpcParameters,
  IntegrationRemovePiRpcResult,
  IntegrationStatusCodexParameters,
  IntegrationStatusCodexResult,
  IntegrationStatusPiRpcParameters,
  IntegrationStatusPiRpcResult,
  InvocationContextShowParameters,
  InvocationContextShowResult,
  LiveTerminalCloseParameters,
  LiveTerminalCloseResult,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerAcquireResult,
  LiveTerminalControllerLease,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerReleaseResult,
  LiveTerminalControllerRequest,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestResult,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalControllerRequestShowResult,
  LiveTerminalCreateParameters,
  LiveTerminalCreateResult,
  LiveTerminalMutationOutcomeUnknown,
  LiveTerminalMutationReceipt,
  LiveTerminalResizeParameters,
  LiveTerminalResizeResult,
  LiveTerminalSession,
  LiveTerminalSignalParameters,
  LiveTerminalSignalResult,
  LiveTerminalWriteParameters,
  LiveTerminalWriteResult,
  LocalNodeEndpoint,
  LocalNodeOperationErrorCode,
  LocalNodeShutdownResult,
  LocalNodeStatusResult,
  MonitorBootstrapCreateResult,
  OrchestrationAggregate,
  OrchestrationAttempt,
  OrchestrationDelivery,
  OrchestrationDispatch,
  OrchestrationDispatchSettleTerminalParameters,
  OrchestrationDispatchSettleTerminalResult,
  OrchestrationDispatchShowParameters,
  OrchestrationDispatchShowResult,
  OrchestrationInboxAckParameters,
  OrchestrationInboxAckResult,
  OrchestrationInboxCheckParameters,
  OrchestrationInboxCheckResult,
  OrchestrationMailbox,
  OrchestrationMessage,
  OrchestrationQuestion,
  OrchestrationQuestionCancelParameters,
  OrchestrationQuestionCancelResult,
  OrchestrationQuestionOpenParameters,
  OrchestrationQuestionOpenResult,
  OrchestrationQuestionReplyParameters,
  OrchestrationQuestionReplyResult,
  OrchestrationRun,
  OrchestrationRunCreateParameters,
  OrchestrationRunCreateResult,
  OrchestrationRunListParameters,
  OrchestrationRunListResult,
  OrchestrationRunShowParameters,
  OrchestrationRunShowResult,
  OrchestrationTask,
  OrchestrationTaskGraph,
  OrchestrationTaskInput,
  OrchestrationTaskListParameters,
  OrchestrationTaskListResult,
  OrchestrationTaskShowParameters,
  OrchestrationTaskShowResult,
  OrchestrationTaskSummary,
  Project,
  ProjectListParameters,
  ProjectListResult,
  ProjectRegisterParameters,
  ProjectRegisterResult,
  ProjectShowParameters,
  ProjectShowResult,
  ProtocolEnvelope,
  ProtocolError,
  ProtocolIdentifier,
  ProtocolMessageKind,
  ProtocolRequestEnvelope,
  ProtocolVersion,
  ProviderPoolListParameters,
  ProviderPoolListResult,
  ProviderPoolSummary,
  ReceiptGetParameters,
  ReceiptGetResult,
  ReceiptListCursor,
  ReceiptListItem,
  ReceiptListParameters,
  ReceiptListResult,
  Repository,
  RuntimeProbeParameters,
  RuntimeProbeResult,
  Session,
  SessionCreateParameters,
  SessionCreateResult,
  SessionEvent,
  SessionEventsListParameters,
  SessionEventsListResult,
  SessionInboxAckParameters,
  SessionInboxAckResult,
  SessionInboxCheckParameters,
  SessionInboxCheckResult,
  SessionListParameters,
  SessionListResult,
  SessionMessageSendParameters,
  SessionMessageSendResult,
  SessionShowParameters,
  SessionShowResult,
  SessionStartParameters,
  SessionStartResult,
  Terminal,
  TerminalChunk,
  TerminalCreateParameters,
  TerminalCreateResult,
  TerminalEvent,
  TerminalEventsListParameters,
  TerminalEventsListResult,
  TerminalListParameters,
  TerminalListResult,
  TerminalReadParameters,
  TerminalReadResult,
  TerminalShowParameters,
  TerminalShowResult,
  Turn,
  TurnInput,
  TurnInterruptParameters,
  TurnInterruptResult,
  TurnSendParameters,
  TurnSendResult,
  TurnShowParameters,
  TurnShowResult,
  TurnTokenUsage,
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
  Workspace,
  WorkspaceCheckout,
  WorkspaceContext,
  WorkspaceContextShowParameters,
  WorkspaceContextShowResult,
  WorkspaceExecutionBinding,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionConfigureResult,
  WorkspaceExecutionResolution,
  WorkspaceExecutionSelection,
  WorkspaceExecutionShowParameters,
  WorkspaceExecutionShowResult,
  WorkspaceListParameters,
  WorkspaceListResult,
  WorkspaceMembership,
  WorkspaceMembershipAttachParameters,
  WorkspaceMembershipAttachResult,
  WorkspaceRepositoryAttachParameters,
  WorkspaceRepositoryAttachResult,
  WorkspaceSelectParameters,
  WorkspaceSelectResult,
  WorkspaceShowParameters,
  WorkspaceShowResult,
  WorkspaceSystemPromptInput,
  WorkspaceSystemPromptMember,
} from "@maiaos/protocol";
export {
  capabilityDescriptorSchema,
  capabilityListSchema,
  capabilityNameSchema,
  createProtocolEnvelopeSchema,
  createRequestEnvelopeSchema,
  createRuntimeSchema,
  createSuccessEnvelopeSchema,
  DEFAULT_ORCHESTRATION_CHECK_PAGE_SIZE,
  DEFAULT_ORCHESTRATION_LIST_PAGE_SIZE,
  DEFAULT_ORCHESTRATION_TASK_LIST_PAGE_SIZE,
  DEFAULT_RECEIPT_LIST_PAGE_SIZE,
  EXECUTION_SCHEMA_VERSION,
  executionCatalogGetParametersSchema,
  executionCatalogGetResultSchema,
  executionProfileSchema,
  executionProviderDescriptorSchema,
  inspectOrchestrationRunCreateAdmission,
  installedHarnessListParametersSchema,
  installedHarnessListResultSchema,
  integrationApplyCodexParametersSchema,
  integrationApplyCodexResultSchema,
  integrationApplyPiRpcParametersSchema,
  integrationApplyPiRpcResultSchema,
  integrationAuthorizationSchema,
  integrationAuthorizationStatusItemSchema,
  integrationPlanCodexParametersSchema,
  integrationPlanCodexResultSchema,
  integrationPlanPiRpcParametersSchema,
  integrationPlanPiRpcResultSchema,
  integrationRemoveCodexParametersSchema,
  integrationRemoveCodexResultSchema,
  integrationRemovePiRpcParametersSchema,
  integrationRemovePiRpcResultSchema,
  integrationStatusCodexParametersSchema,
  integrationStatusCodexResultSchema,
  integrationStatusPiRpcParametersSchema,
  integrationStatusPiRpcResultSchema,
  INVOCATION_CONTEXT_ACTOR_LOCAL_USER,
  INVOCATION_CONTEXT_ALLOWED_ACTION_SHOW,
  INVOCATION_CONTEXT_CLIENT_PRINCIPAL_ID,
  INVOCATION_CONTEXT_ERROR_NODE_UNAVAILABLE,
  INVOCATION_CONTEXT_ERROR_OVERRIDE_FORBIDDEN,
  INVOCATION_CONTEXT_SCHEMA_VERSION,
  invocationContextShowParametersSchema,
  invocationContextShowResultSchema,
  liveTerminalCloseParametersSchema,
  liveTerminalCloseResultSchema,
  liveTerminalControllerAcquireParametersSchema,
  liveTerminalControllerAcquireResultSchema,
  liveTerminalControllerReleaseParametersSchema,
  liveTerminalControllerReleaseResultSchema,
  liveTerminalControllerRequestParametersSchema,
  liveTerminalControllerRequestResultSchema,
  liveTerminalControllerRequestShowParametersSchema,
  liveTerminalControllerRequestShowResultSchema,
  liveTerminalCreateParametersSchema,
  liveTerminalCreateResultSchema,
  liveTerminalResizeParametersSchema,
  liveTerminalResizeResultSchema,
  liveTerminalSignalParametersSchema,
  liveTerminalSignalResultSchema,
  liveTerminalWriteParametersSchema,
  liveTerminalWriteResultSchema,
  LOCAL_DEFAULT_POLICY_ID,
  LOCAL_HOST_PROFILE_ID,
  LOCAL_HOST_PROVIDER_ID,
  localNodeEndpointSchema,
  localNodeOperationErrorCodeSchema,
  localNodeRequestPayloadSchema,
  localNodeShutdownResultSchema,
  localNodeStatusResultSchema,
  MAIA_PROTOCOL_VERSION,
  MAX_ORCHESTRATION_CHECK_PAGE_SIZE,
  MAX_ORCHESTRATION_LIST_PAGE_SIZE,
  MAX_ORCHESTRATION_TASK_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_PAGE_SIZE,
  MAX_RECEIPT_LIST_RESULT_BYTES,
  MAX_SESSION_INBOX_CHECK_LIMIT,
  MAX_SESSION_MESSAGE_BODY_BYTES,
  MAX_SESSION_MESSAGE_SUBJECT_BYTES,
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_CONTROLLER_LEASE_MS,
  MAX_TERMINAL_GENERATION,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  MAX_TERMINAL_INPUT_SEQUENCE,
  MAX_TERMINAL_ROWS,
  MAX_TURN_INPUT_BYTES,
  MIN_TERMINAL_COLUMNS,
  MIN_TERMINAL_CONTROLLER_LEASE_MS,
  MIN_TERMINAL_ROWS,
  monitorBootstrapCreateResultSchema,
  orchestrationDispatchSettleTerminalParametersSchema,
  orchestrationDispatchSettleTerminalResultSchema,
  orchestrationDispatchShowParametersSchema,
  orchestrationDispatchShowResultSchema,
  orchestrationInboxAckParametersSchema,
  orchestrationInboxAckResultSchema,
  orchestrationInboxCheckParametersSchema,
  orchestrationInboxCheckResultSchema,
  orchestrationQuestionCancelParametersSchema,
  orchestrationQuestionCancelResultSchema,
  orchestrationQuestionOpenParametersSchema,
  orchestrationQuestionOpenResultSchema,
  orchestrationQuestionReplyParametersSchema,
  orchestrationQuestionReplyResultSchema,
  orchestrationRunCreateParametersSchema,
  orchestrationRunCreateResultSchema,
  orchestrationRunListParametersSchema,
  orchestrationRunListResultSchema,
  orchestrationRunShowParametersSchema,
  orchestrationRunShowResultSchema,
  orchestrationTaskGraphSchema,
  orchestrationTaskListParametersSchema,
  orchestrationTaskListResultSchema,
  orchestrationTaskShowParametersSchema,
  orchestrationTaskShowResultSchema,
  orchestrationTaskSummarySchema,
  placementPolicySchema,
  projectListParametersSchema,
  projectListResultSchema,
  projectRegisterParametersSchema,
  projectRegisterResultSchema,
  projectSchema,
  projectShowParametersSchema,
  projectShowResultSchema,
  protocolErrorCodeSchema,
  protocolErrorEnvelopeSchema,
  protocolErrorSchema,
  protocolIdentifierSchema,
  protocolMessageKindSchema,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
  protocolVersionSchema,
  PROVIDER_SCHEMA_VERSION,
  providerPoolListParametersSchema,
  providerPoolListResultSchema,
  providerPoolSummarySchema,
  receiptGetParametersSchema,
  receiptListCursorSchema,
  receiptListItemSchema,
  receiptListParametersSchema,
  receiptListResultSchema,
  repositorySchema,
  runtimeProbeParametersSchema,
  runtimeProbeResultSchema,
  sessionCreateParametersSchema,
  sessionCreateResultSchema,
  sessionEventSchema,
  sessionEventsListParametersSchema,
  sessionEventsListResultSchema,
  sessionInboxAckParametersSchema,
  sessionInboxAckResultSchema,
  sessionInboxCheckParametersSchema,
  sessionInboxCheckResultSchema,
  sessionListParametersSchema,
  sessionListResultSchema,
  sessionMessageSendParametersSchema,
  sessionMessageSendResultSchema,
  sessionSchema,
  sessionShowParametersSchema,
  sessionShowResultSchema,
  sessionStartParametersSchema,
  sessionStartResultSchema,
  terminalChunkSchema,
  terminalCreateParametersSchema,
  terminalCreateResultSchema,
  terminalEventSchema,
  terminalEventsListParametersSchema,
  terminalEventsListResultSchema,
  terminalListParametersSchema,
  terminalListResultSchema,
  terminalReadParametersSchema,
  terminalReadResultSchema,
  terminalSchema,
  terminalShowParametersSchema,
  terminalShowResultSchema,
  turnInputSchema,
  turnInterruptParametersSchema,
  turnInterruptResultSchema,
  turnSchema,
  turnSendParametersSchema,
  turnSendResultSchema,
  turnShowParametersSchema,
  turnShowResultSchema,
  turnTokenUsageSchema,
  voicePiRelayParametersSchema,
  voicePiRelayPreviewParametersSchema,
  voicePiRelayPreviewResultSchema,
  voicePiRelayReconcileParametersSchema,
  voicePiRelayReconcileResultSchema,
  voicePiRelayResultSchema,
  workspaceCheckoutSchema,
  workspaceContextSchema,
  workspaceContextShowParametersSchema,
  workspaceContextShowResultSchema,
  workspaceExecutionBindingSchema,
  workspaceExecutionConfigureParametersSchema,
  workspaceExecutionConfigureResultSchema,
  workspaceExecutionResolutionSchema,
  workspaceExecutionSelectionSchema,
  workspaceExecutionShowParametersSchema,
  workspaceExecutionShowResultSchema,
  workspaceListParametersSchema,
  workspaceListResultSchema,
  workspaceMembershipAttachParametersSchema,
  workspaceMembershipAttachResultSchema,
  workspaceMembershipSchema,
  workspaceRepositoryAttachParametersSchema,
  workspaceRepositoryAttachResultSchema,
  workspaceSchema,
  workspaceSelectParametersSchema,
  workspaceSelectResultSchema,
  workspaceShowParametersSchema,
  workspaceShowResultSchema,
  workspaceSystemPromptInputSchema,
  workspaceSystemPromptMemberSchema,
} from "@maiaos/protocol";
export type {
  ExecutionCommandOperation,
  ExecutionCommandRunParameters,
  ExecutionCommandRunResult,
  ExecutionFileReadOperation,
  ExecutionFileReadParameters,
  ExecutionFileReadResult,
  ExecutionPlacementCreateParameters,
  ExecutionPlacementCreateResult,
  ExecutionPlacementShowParameters,
  ExecutionPlacementShowResult,
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
  ExecutionWorktreeCheckpoint,
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointCreateResult,
  ExecutionWorktreeCheckpointOperation,
  ExecutionWorktreeCheckpointShowParameters,
  ExecutionWorktreeCheckpointShowResult,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeCreateResult,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeImportResult,
  ExecutionWorktreeInstance,
  ExecutionWorktreeOperation,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeReconcileResult,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemoveApplyResult,
  ExecutionWorktreeRemovePlanParameters,
  ExecutionWorktreeRemovePlanResult,
  ExecutionWorktreeStatusParameters,
  ExecutionWorktreeStatusResult,
} from "@maiaos/protocol/execution-candidate";
export {
  executionCommandOperationSchema,
  executionCommandRunParametersSchema,
  executionCommandRunResultSchema,
  executionFileReadOperationSchema,
  executionFileReadParametersSchema,
  executionFileReadResultSchema,
  executionPlacementCreateParametersSchema,
  executionPlacementCreateResultSchema,
  executionPlacementShowParametersSchema,
  executionPlacementShowResultSchema,
  executionRelocationApplyParametersSchema,
  executionRelocationApplyResultSchema,
  executionRelocationPlanParametersSchema,
  executionRelocationPlanResultSchema,
  executionRelocationReconcileParametersSchema,
  executionRelocationReconcileResultSchema,
  executionRelocationShowParametersSchema,
  executionRelocationShowResultSchema,
  executionWorktreeCheckpointCreateParametersSchema,
  executionWorktreeCheckpointCreateResultSchema,
  executionWorktreeCheckpointOperationSchema,
  executionWorktreeCheckpointSchema,
  executionWorktreeCheckpointShowParametersSchema,
  executionWorktreeCheckpointShowResultSchema,
  executionWorktreeCreateParametersSchema,
  executionWorktreeCreateResultSchema,
  executionWorktreeImportParametersSchema,
  executionWorktreeImportResultSchema,
  executionWorktreeInstanceSchema,
  executionWorktreeOperationSchema,
  executionWorktreeReconcileParametersSchema,
  executionWorktreeReconcileResultSchema,
  executionWorktreeRemoveApplyParametersSchema,
  executionWorktreeRemoveApplyResultSchema,
  executionWorktreeRemovePlanParametersSchema,
  executionWorktreeRemovePlanResultSchema,
  executionWorktreeStatusParametersSchema,
  executionWorktreeStatusResultSchema,
} from "@maiaos/protocol/execution-candidate";

export type CancellationSignal = AbortSignal;

export type TransportRequestOptions = {
  readonly signal?: CancellationSignal;
};

export type MaiaTransport = {
  readonly request: (
    envelope: ProtocolRequestEnvelope<unknown>,
    options?: TransportRequestOptions,
  ) => Promise<unknown>;
};

export type RuntimeSchema<TValue> = RuntimeParser<TValue>;

export type MaiaRequest<TInput, TOutput> = {
  readonly inputSchema: RuntimeSchema<TInput>;
  readonly messageId: string;
  readonly outputSchema: RuntimeSchema<TOutput>;
  readonly payload: TInput;
  readonly signal?: CancellationSignal;
};

export type MaiaClientErrorCode =
  | "cancelled"
  | "correlation_mismatch"
  | "invalid_request"
  | "invalid_response"
  | "remote_error"
  | "transport_failure"
  | LocalNodeOperationErrorCode;

export class MaiaClientError extends Error {
  public readonly code: MaiaClientErrorCode;

  public readonly remoteError?: ProtocolError;

  public constructor(
    code: MaiaClientErrorCode,
    message: string,
    options?: ErrorOptions & { readonly remoteError?: ProtocolError },
  ) {
    super(message, options);
    this.name = "MaiaClientError";
    this.code = code;
    this.remoteError = options?.remoteError;
  }
}

export type MaiaClient = {
  readonly request: <TInput, TOutput>(
    request: MaiaRequest<TInput, TOutput>,
  ) => Promise<TOutput>;
};

export type { LocalNodeRequestOptions } from "./request-options.js";

export type LocalNodeClient = ExecutionRelocationClient &
  ProviderPoolClient &
  SessionMailboxClient & {
    readonly acknowledgeOrchestrationDelivery: (
      parameters: OrchestrationInboxAckParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationInboxAckResult>;
    readonly acquireTerminalController: (
      parameters: LiveTerminalControllerAcquireParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerAcquireResult>;
    readonly applyCodexIntegration: (
      parameters: IntegrationApplyCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyCodexResult>;
    readonly applyPiRpcIntegration: (
      parameters: IntegrationApplyPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationApplyPiRpcResult>;
    readonly attachWorkspaceMembership: (
      parameters: WorkspaceMembershipAttachParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceMembershipAttachResult>;
    readonly attachWorkspaceRepository: (
      parameters: WorkspaceRepositoryAttachParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceRepositoryAttachResult>;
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
    readonly listProjects: (
      parameters: ProjectListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ProjectListResult>;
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
    readonly listWorkspaces: (
      parameters: WorkspaceListParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceListResult>;
    readonly openOrchestrationQuestion: (
      parameters: OrchestrationQuestionOpenParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<OrchestrationQuestionOpenResult>;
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
    readonly previewVoiceToPi: (
      parameters: VoicePiRelayPreviewParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<VoicePiRelayPreviewResult>;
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
    readonly reconcileVoiceToPi: (
      parameters: VoicePiRelayReconcileParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<VoicePiRelayReconcileResult>;
    readonly registerProject: (
      parameters: ProjectRegisterParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ProjectRegisterResult>;
    readonly relayVoiceToPi: (
      parameters: VoicePiRelayParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<VoicePiRelayResult>;
    readonly releaseTerminalController: (
      parameters: LiveTerminalControllerReleaseParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalControllerReleaseResult>;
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
    readonly runExecutionCommand: (
      parameters: ExecutionCommandRunParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ExecutionCommandRunResult>;
    readonly selectWorkspace: (
      parameters: WorkspaceSelectParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceSelectResult>;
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
    readonly showProject: (
      parameters: ProjectShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<ProjectShowResult>;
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
    readonly showWorkspace: (
      parameters: WorkspaceShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceShowResult>;
    readonly showWorkspaceContext: (
      parameters: WorkspaceContextShowParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<WorkspaceContextShowResult>;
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
    readonly startSession: (
      parameters: SessionStartParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<SessionStartResult>;
    readonly status: (
      options: LocalNodeRequestOptions,
    ) => Promise<LocalNodeStatusResult>;
    readonly statusCodexIntegration: (
      parameters: IntegrationStatusCodexParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusCodexResult>;
    readonly statusPiRpcIntegration: (
      parameters: IntegrationStatusPiRpcParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<IntegrationStatusPiRpcResult>;
    readonly writeTerminalInput: (
      parameters: LiveTerminalWriteParameters,
      options: LocalNodeRequestOptions,
    ) => Promise<LiveTerminalWriteResult>;
  };

const requireMatchingCorrelation = (
  response: { readonly correlationId?: string },
  requestMessageId: string,
): void => {
  if (response.correlationId !== requestMessageId) {
    throw new MaiaClientError(
      "correlation_mismatch",
      "The Maia response did not match the request message.",
    );
  }
};

const createRequestEnvelope = <TInput, TOutput>(
  request: MaiaRequest<TInput, TOutput>,
): ProtocolRequestEnvelope<TInput> => {
  try {
    const envelope = {
      kind: "request",
      messageId: request.messageId,
      payload: request.inputSchema.parse(request.payload),
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;

    protocolRequestEnvelopeSchema.parse(envelope);
    return envelope;
  } catch (error) {
    throw new MaiaClientError(
      "invalid_request",
      "The Maia request failed runtime validation.",
      { cause: error },
    );
  }
};

const parseSuccessResult = (
  rawResponse: unknown,
  requestMessageId: string,
): unknown => {
  try {
    const response = protocolSuccessEnvelopeSchema.parse(rawResponse);

    requireMatchingCorrelation(response, requestMessageId);
    return response.payload.result;
  } catch (error) {
    if (error instanceof MaiaClientError) {
      throw error;
    }

    throw new MaiaClientError(
      "invalid_response",
      "The Maia response envelope failed runtime validation.",
      { cause: error },
    );
  }
};

const parseOutput = <TOutput>(
  outputSchema: RuntimeSchema<TOutput>,
  output: unknown,
): TOutput => {
  try {
    return outputSchema.parse(output);
  } catch (error) {
    throw new MaiaClientError(
      "invalid_response",
      "The Maia response payload failed runtime validation.",
      { cause: error },
    );
  }
};

const rejectRemoteError = (
  rawResponse: unknown,
  requestMessageId: string,
): void => {
  const response = protocolErrorEnvelopeSchema.safeParse(rawResponse);

  if (response.success) {
    requireMatchingCorrelation(response.data, requestMessageId);
    const localCode = localNodeOperationErrorCodeSchema.safeParse(
      response.data.payload.error.code,
    );
    throw new MaiaClientError(
      localCode.success ? localCode.data : "remote_error",
      response.data.payload.error.message,
      { remoteError: response.data.payload.error },
    );
  }
};

const requestTransport = async (
  transport: MaiaTransport,
  envelope: ProtocolRequestEnvelope<unknown>,
  signal?: CancellationSignal,
): Promise<unknown> => {
  if (cancellationRequested(signal)) {
    throw new MaiaClientError("cancelled", "The Maia request was cancelled.");
  }

  try {
    const options = signal === undefined ? undefined : { signal };

    return await transport.request(envelope, options);
  } catch (error) {
    if (error instanceof MaiaClientError) throw error;
    if (cancellationRequested(signal)) {
      throw new MaiaClientError(
        "cancelled",
        "The Maia request was cancelled.",
        {
          cause: error,
        },
      );
    }

    throw new MaiaClientError(
      "transport_failure",
      "The Maia transport request failed.",
      { cause: error },
    );
  }
};

const cancellationRequested = (signal?: CancellationSignal): boolean =>
  signal?.aborted ?? false;

const executeRequest = async <TInput, TOutput>(
  transport: MaiaTransport,
  request: MaiaRequest<TInput, TOutput>,
): Promise<TOutput> => {
  const requestEnvelope = createRequestEnvelope(request);
  const rawResponse = await requestTransport(
    transport,
    requestEnvelope,
    request.signal,
  );

  rejectRemoteError(rawResponse, request.messageId);
  return parseOutput(
    request.outputSchema,
    parseSuccessResult(rawResponse, request.messageId),
  );
};

export const createMaiaClient = (transport: MaiaTransport): MaiaClient => ({
  request: (request) => executeRequest(transport, request),
});

const makeLocalNodeRequester =
  (client: MaiaClient): LocalNodeRequester =>
  (payload, outputSchema, { messageId, signal }) =>
    client.request({
      inputSchema: localNodeRequestPayloadSchema,
      messageId,
      outputSchema,
      payload,
      signal,
    });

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

const makeProjectOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "listProjects" | "registerProject" | "showProject"
> => ({
  listProjects: (parameters, options) =>
    request(
      { method: "project.list", parameters },
      projectListResultSchema,
      options,
    ),
  registerProject: (parameters, options) =>
    request(
      { method: "project.register", parameters },
      projectRegisterResultSchema,
      options,
    ),
  showProject: (parameters, options) =>
    request(
      { method: "project.show", parameters },
      projectShowResultSchema,
      options,
    ),
});

const invalidWorkspaceResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Workspace response did not match the request.",
  );
};

const requestWorkspaceMembershipAttach = async (
  request: LocalNodeRequester,
  parameters: WorkspaceMembershipAttachParameters,
  options: LocalNodeRequestOptions,
) => {
  const result = await request(
    { method: "workspace.membership.attach", parameters },
    workspaceMembershipAttachResultSchema,
    options,
  );
  return result.receipt.commandId === parameters.commandId &&
    result.workspace.id === parameters.workspaceId &&
    result.membership.workspaceId === parameters.workspaceId &&
    result.membership.projectId === parameters.projectId &&
    result.membership.repositoryId === parameters.repositoryId
    ? result
    : invalidWorkspaceResponse();
};

const requestWorkspaceSelect = async (
  request: LocalNodeRequester,
  parameters: WorkspaceSelectParameters,
  options: LocalNodeRequestOptions,
) => {
  const result = await request(
    { method: "workspace.select", parameters },
    workspaceSelectResultSchema,
    options,
  );
  return result.receipt.commandId === parameters.commandId &&
    result.workspace.id === parameters.workspaceId &&
    result.context.systemPromptInput.focus.projectId === parameters.projectId &&
    result.context.systemPromptInput.focus.repositoryId ===
      parameters.repositoryId
    ? result
    : invalidWorkspaceResponse();
};

const invalidVoicePiRelayResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Pi voice relay response did not match the request.",
  );
};

type VoiceRelayOperationParameters<
  TName extends "previewVoiceToPi" | "reconcileVoiceToPi" | "relayVoiceToPi",
> = Parameters<LocalNodeClient[TName]>;

const requestVoicePiRelayPreview = async (
  request: LocalNodeRequester,
  parameters: VoiceRelayOperationParameters<"previewVoiceToPi">[0],
  options: VoiceRelayOperationParameters<"previewVoiceToPi">[1],
) => {
  const result = await request(
    { method: "voice.pi.relay.preview", parameters },
    voicePiRelayPreviewResultSchema,
    options,
  );
  return result.commandId === parameters.commandId &&
    result.workspaceId === parameters.workspaceId &&
    result.workspaceRevision === parameters.expectedWorkspaceRevision &&
    result.contextRevision === parameters.expectedContextRevision
    ? result
    : invalidVoicePiRelayResponse();
};

const requestVoicePiRelayReconcile = async (
  request: LocalNodeRequester,
  parameters: VoiceRelayOperationParameters<"reconcileVoiceToPi">[0],
  options: VoiceRelayOperationParameters<"reconcileVoiceToPi">[1],
) => {
  const result = await request(
    { method: "voice.pi.relay.reconcile", parameters },
    voicePiRelayReconcileResultSchema,
    options,
  );
  return result.commandId === parameters.commandId
    ? result
    : invalidVoicePiRelayResponse();
};

const requestConfirmedVoicePiRelay = async (
  request: LocalNodeRequester,
  parameters: VoiceRelayOperationParameters<"relayVoiceToPi">[0],
  options: VoiceRelayOperationParameters<"relayVoiceToPi">[1],
) => {
  const result = await request(
    { method: "voice.pi.relay", parameters },
    voicePiRelayResultSchema,
    options,
  );
  return result.commandId === parameters.commandId &&
    result.workspaceId === parameters.workspaceId &&
    result.sessionId === parameters.sessionId &&
    result.workspaceRevision === parameters.expectedWorkspaceRevision &&
    result.contextRevision === parameters.expectedContextRevision
    ? result
    : invalidVoicePiRelayResponse();
};

const makeVoicePiRelayOperation = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "previewVoiceToPi" | "reconcileVoiceToPi" | "relayVoiceToPi"
> => ({
  previewVoiceToPi: (parameters, options) =>
    requestVoicePiRelayPreview(request, parameters, options),
  reconcileVoiceToPi: (parameters, options) =>
    requestVoicePiRelayReconcile(request, parameters, options),
  relayVoiceToPi: (parameters, options) =>
    requestConfirmedVoicePiRelay(request, parameters, options),
});

const makeWorkspaceContextOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "attachWorkspaceMembership" | "selectWorkspace" | "showWorkspaceContext"
> => ({
  attachWorkspaceMembership: (parameters, options) =>
    requestWorkspaceMembershipAttach(request, parameters, options),
  selectWorkspace: (parameters, options) =>
    requestWorkspaceSelect(request, parameters, options),
  showWorkspaceContext: (parameters, options) =>
    request(
      { method: "workspace.context.show", parameters },
      workspaceContextShowResultSchema,
      options,
    ),
});

const makeWorkspaceOperations = (
  request: LocalNodeRequester,
): Pick<
  LocalNodeClient,
  "attachWorkspaceRepository" | "listWorkspaces" | "showWorkspace"
> => ({
  attachWorkspaceRepository: (parameters, options) =>
    request(
      { method: "workspace.repository.attach", parameters },
      workspaceRepositoryAttachResultSchema,
      options,
    ),
  listWorkspaces: (parameters, options) =>
    request(
      { method: "workspace.list", parameters },
      workspaceListResultSchema,
      options,
    ),
  showWorkspace: (parameters, options) =>
    request(
      { method: "workspace.show", parameters },
      workspaceShowResultSchema,
      options,
    ),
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
  "applyCodexIntegration" | "applyPiRpcIntegration"
> => ({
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
  "removeCodexIntegration" | "removePiRpcIntegration"
> => ({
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
): Pick<LocalNodeClient, "planCodexIntegration" | "planPiRpcIntegration"> => ({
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
  "statusCodexIntegration" | "statusPiRpcIntegration"
> => ({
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
  "createSession" | "startSession"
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
  startSession: (parameters, options) =>
    request(
      { method: "session.start", parameters },
      sessionStartResultSchema,
      options,
    ),
});

type SessionQueryOperations = Pick<
  LocalNodeClient,
  "listSessionEvents" | "listSessions" | "showSession"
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
  showSession: (parameters, options) =>
    request(
      { method: "session.show", parameters },
      sessionShowResultSchema,
      options,
    ),
});

const makeTurnOperations = (
  request: LocalNodeRequester,
): Pick<LocalNodeClient, "interruptTurn" | "sendTurn" | "showTurn"> => ({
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

// Flat operation composition keeps the public client surface mechanically auditable.
// eslint-disable-next-line max-lines-per-function
const makeLocalNodeClient = (request: LocalNodeRequester): LocalNodeClient => ({
  ...makeExecutionOperations(request),
  ...makeExecutionRelocationClient(request),
  ...makeIntegrationAuthorizationOperations(request),
  ...makeInvocationContextOperations(request),
  ...makeLifecycleOperations(request),
  ...makeOrchestrationInboxOperations(request),
  ...makeOrchestrationQuestionOperations(request),
  ...makeOrchestrationRunOperations(request),
  ...makeOrchestrationTaskOperations(request),
  ...makeOrchestrationDispatchShowOperation(request),
  ...makeOrchestrationSettlementOperation(request),
  ...makeProjectOperations(request),
  ...makeProviderPoolClient(request),
  ...makeReceiptOperations(request),
  ...makeRuntimeOperations(request),
  ...makeSessionCommandOperations(request),
  ...makeSessionMailboxClient(request),
  ...makeSessionQueryOperations(request),
  ...makeTerminalControllerOperations(request),
  ...makeTerminalControllerQueryOperation(request),
  ...makeTerminalCreateOperation(request),
  ...makeTerminalMutationOperations(request),
  ...makeTerminalQueryOperations(request),
  ...makeTerminalReadOperation(request),
  ...makeTerminalWriteOperation(request),
  ...makeTurnOperations(request),
  ...makeVoicePiRelayOperation(request),
  ...makeWorkspaceContextOperations(request),
  ...makeWorkspaceOperations(request),
});

export const createLocalNodeClient = (
  transport: MaiaTransport,
): LocalNodeClient =>
  makeLocalNodeClient(makeLocalNodeRequester(createMaiaClient(transport)));
