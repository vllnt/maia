import type {
  ReceiptGetParameters,
  ReceiptGetResult,
  ReceiptListParameters,
  ReceiptListResult,
} from "../command-receipt/contract.js";
import type {
  ProtocolEnvelope,
  ProtocolError,
  ProtocolRequestEnvelope,
} from "../envelope.js";
import type {
  ExecutionCatalogGetParameters,
  ExecutionResult,
  WorkspaceExecutionConfigureParameters,
  WorkspaceExecutionShowParameters,
} from "../execution/contract.js";
import type { ExecutionFileReadParameters } from "../execution/file-operation-contract.js";
import type { ExecutionCommandRunParameters } from "../execution/operation-contract.js";
import type {
  ExecutionPlacementCreateParameters,
  ExecutionPlacementShowParameters,
} from "../execution/placement-contract.js";
import type {
  ExecutionRelocationApplyParameters,
  ExecutionRelocationApplyResult,
  ExecutionRelocationPlanParameters,
  ExecutionRelocationPlanResult,
  ExecutionRelocationReconcileParameters,
  ExecutionRelocationReconcileResult,
  ExecutionRelocationShowParameters,
  ExecutionRelocationShowResult,
} from "../execution/relocation-operation-contract.js";
import type {
  ExecutionWorktreeCheckpointCreateParameters,
  ExecutionWorktreeCheckpointShowParameters,
  ExecutionWorktreeCreateParameters,
  ExecutionWorktreeImportParameters,
  ExecutionWorktreeReconcileParameters,
  ExecutionWorktreeRemoveApplyParameters,
  ExecutionWorktreeRemovePlanParameters,
  ExecutionWorktreeStatusParameters,
  ExecutionWorktreeSuccessResult,
} from "../execution/worktree-operation-contract.js";
import type {
  InstalledHarnessListParameters,
  InstalledHarnessListResult,
} from "../harness/installed/contract.js";
import type {
  IntegrationApplyCodexParameters,
  IntegrationApplyPiRpcParameters,
  IntegrationAuthorizationResult,
  IntegrationPlanCodexParameters,
  IntegrationPlanPiRpcParameters,
  IntegrationRemoveCodexParameters,
  IntegrationRemovePiRpcParameters,
  IntegrationStatusCodexParameters,
  IntegrationStatusPiRpcParameters,
} from "../integration-authorization/contract.js";
import type {
  InvocationContextResult,
  InvocationContextShowParameters,
} from "../invocation-context/contract.js";
import type {
  OrchestrationDispatchSettleTerminalParameters,
  OrchestrationDispatchShowParameters,
  OrchestrationInboxAckParameters,
  OrchestrationInboxCheckParameters,
  OrchestrationQuestionCancelParameters,
  OrchestrationQuestionOpenParameters,
  OrchestrationQuestionReplyParameters,
  OrchestrationResult,
  OrchestrationRunCreateParameters,
  OrchestrationRunListParameters,
  OrchestrationRunShowParameters,
  OrchestrationTaskListParameters,
  OrchestrationTaskShowParameters,
} from "../orchestration/contract.js";
import type {
  ProjectListParameters,
  ProjectRegisterParameters,
  ProjectShowParameters,
  ProjectWorkspaceResult,
  WorkspaceContextShowParameters,
  WorkspaceListParameters,
  WorkspaceMembershipAttachParameters,
  WorkspaceRepositoryAttachParameters,
  WorkspaceSelectParameters,
  WorkspaceShowParameters,
} from "../project-workspace/contract.js";
import type {
  ProviderPoolListParameters,
  ProviderPoolListResult,
} from "../provider/contract.js";
import type {
  RuntimeProbeParameters,
  RuntimeProbeResult,
} from "../runtime/contract.js";
import type { InferRuntimeSchema, RuntimeSchema } from "../runtime-schema.js";
import { makeEffectRuntimeSchema } from "../runtime-schema-effect.js";
import type {
  SessionCreateParameters,
  SessionEventsListParameters,
  SessionInboxAckParameters,
  SessionInboxCheckParameters,
  SessionListParameters,
  SessionMessageSendParameters,
  SessionResult,
  SessionShowParameters,
  SessionStartParameters,
} from "../session/contract.js";
import type {
  TerminalCreateParameters,
  TerminalEventsListParameters,
  TerminalListParameters,
  TerminalReadParameters,
  TerminalResult,
  TerminalShowParameters,
} from "../terminal/contract.js";
import type {
  LiveTerminalCloseParameters,
  LiveTerminalControllerAcquireParameters,
  LiveTerminalControllerReleaseParameters,
  LiveTerminalControllerRenewParameters,
  LiveTerminalControllerRequestParameters,
  LiveTerminalControllerRequestShowParameters,
  LiveTerminalDeleteParameters,
  LiveTerminalObserverAttachParameters,
  LiveTerminalObserverCheckParameters,
  LiveTerminalObserverDetachParameters,
  LiveTerminalObserverResyncParameters,
  LiveTerminalReconcileParameters,
  LiveTerminalResizeParameters,
  LiveTerminalRestartParameters,
  LiveTerminalSignalParameters,
  LiveTerminalWriteParameters,
} from "../terminal/live-contract.js";
import type {
  TurnInterruptParameters,
  TurnResult,
  TurnSendParameters,
  TurnShowParameters,
} from "../turn/contract.js";
import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "../voice/contract.js";

import {
  localNodeAuthenticatedRequestEffectSchema,
  localNodeAuthenticationEffectSchema,
  localNodeConnectionDescriptorEffectSchema,
  localNodeEndpointEffectSchema,
  localNodeInvocationAuthenticationEffectSchema,
  localNodeLifecycleEffectSchema,
  localNodeOperationErrorCodeEffectSchema,
  localNodeReadyRecordEffectSchema,
  localNodeRequestEnvelopeEffectSchema,
  localNodeRequestPayloadEffectSchema,
  localNodeResponseEnvelopeEffectSchema,
  localNodeShutdownResultEffectSchema,
  localNodeStatusResultEffectSchema,
  localNodeSuccessEnvelopeEffectSchema,
  localNodeSuccessResultEffectSchema,
  localNodeTokenEffectSchema,
  monitorBootstrapCreateResultEffectSchema,
} from "./effect-schema.js";
import {
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
  LOCAL_NODE_REQUEST_METHODS,
  type LocalNodeRequestMethod,
} from "./methods.js";

export const localNodeLifecycleSchema = makeEffectRuntimeSchema(
  localNodeLifecycleEffectSchema,
);
export type LocalNodeLifecycle = InferRuntimeSchema<
  typeof localNodeLifecycleSchema
>;

export const localNodeOperationErrorCodeSchema = makeEffectRuntimeSchema(
  localNodeOperationErrorCodeEffectSchema,
);
export type LocalNodeOperationErrorCode = InferRuntimeSchema<
  typeof localNodeOperationErrorCodeSchema
>;

type LocalNodeRequest<TMethod extends string, TParameters> = {
  readonly method: TMethod;
  readonly parameters: TParameters;
};

export type LocalNodeRequestPayload =
  | LocalNodeRequest<"context.show", InvocationContextShowParameters>
  | LocalNodeRequest<"execution.catalog.get", ExecutionCatalogGetParameters>
  | LocalNodeRequest<
      "execution.checkpoint.create",
      ExecutionWorktreeCheckpointCreateParameters
    >
  | LocalNodeRequest<
      "execution.checkpoint.show",
      ExecutionWorktreeCheckpointShowParameters
    >
  | LocalNodeRequest<"execution.command.run", ExecutionCommandRunParameters>
  | LocalNodeRequest<"execution.file.read", ExecutionFileReadParameters>
  | LocalNodeRequest<
      "execution.placement.create",
      ExecutionPlacementCreateParameters
    >
  | LocalNodeRequest<
      "execution.placement.show",
      ExecutionPlacementShowParameters
    >
  | LocalNodeRequest<
      "execution.relocation.apply",
      ExecutionRelocationApplyParameters
    >
  | LocalNodeRequest<
      "execution.relocation.plan",
      ExecutionRelocationPlanParameters
    >
  | LocalNodeRequest<
      "execution.relocation.reconcile",
      ExecutionRelocationReconcileParameters
    >
  | LocalNodeRequest<
      "execution.relocation.show",
      ExecutionRelocationShowParameters
    >
  | LocalNodeRequest<
      "execution.worktree.create",
      ExecutionWorktreeCreateParameters
    >
  | LocalNodeRequest<
      "execution.worktree.import",
      ExecutionWorktreeImportParameters
    >
  | LocalNodeRequest<
      "execution.worktree.reconcile",
      ExecutionWorktreeReconcileParameters
    >
  | LocalNodeRequest<
      "execution.worktree.remove.apply",
      ExecutionWorktreeRemoveApplyParameters
    >
  | LocalNodeRequest<
      "execution.worktree.remove.plan",
      ExecutionWorktreeRemovePlanParameters
    >
  | LocalNodeRequest<
      "execution.worktree.status",
      ExecutionWorktreeStatusParameters
    >
  | LocalNodeRequest<"harness.installed.list", InstalledHarnessListParameters>
  | LocalNodeRequest<"integration.apply.codex", IntegrationApplyCodexParameters>
  | LocalNodeRequest<
      "integration.apply.pi-rpc",
      IntegrationApplyPiRpcParameters
    >
  | LocalNodeRequest<"integration.plan.codex", IntegrationPlanCodexParameters>
  | LocalNodeRequest<"integration.plan.pi-rpc", IntegrationPlanPiRpcParameters>
  | LocalNodeRequest<
      "integration.remove.codex",
      IntegrationRemoveCodexParameters
    >
  | LocalNodeRequest<
      "integration.remove.pi-rpc",
      IntegrationRemovePiRpcParameters
    >
  | LocalNodeRequest<
      "integration.status.codex",
      IntegrationStatusCodexParameters
    >
  | LocalNodeRequest<
      "integration.status.pi-rpc",
      IntegrationStatusPiRpcParameters
    >
  | LocalNodeRequest<
      "monitor.bootstrap.create",
      Readonly<Record<string, never>>
    >
  | LocalNodeRequest<"node.shutdown", Readonly<Record<string, never>>>
  | LocalNodeRequest<"node.status", Readonly<Record<string, never>>>
  | LocalNodeRequest<"project.list", ProjectListParameters>
  | LocalNodeRequest<"project.register", ProjectRegisterParameters>
  | LocalNodeRequest<"project.show", ProjectShowParameters>
  | LocalNodeRequest<"provider.pool.list", ProviderPoolListParameters>
  | LocalNodeRequest<"receipt.get", ReceiptGetParameters>
  | LocalNodeRequest<"receipt.list", ReceiptListParameters>
  | LocalNodeRequest<"run.create", OrchestrationRunCreateParameters>
  | LocalNodeRequest<
      "run.dispatch.settle-terminal",
      OrchestrationDispatchSettleTerminalParameters
    >
  | LocalNodeRequest<"run.dispatch.show", OrchestrationDispatchShowParameters>
  | LocalNodeRequest<"run.inbox.ack", OrchestrationInboxAckParameters>
  | LocalNodeRequest<"run.inbox.check", OrchestrationInboxCheckParameters>
  | LocalNodeRequest<"run.list", OrchestrationRunListParameters>
  | LocalNodeRequest<
      "run.question.cancel",
      OrchestrationQuestionCancelParameters
    >
  | LocalNodeRequest<"run.question.open", OrchestrationQuestionOpenParameters>
  | LocalNodeRequest<"run.question.reply", OrchestrationQuestionReplyParameters>
  | LocalNodeRequest<"run.show", OrchestrationRunShowParameters>
  | LocalNodeRequest<"run.task.list", OrchestrationTaskListParameters>
  | LocalNodeRequest<"run.task.show", OrchestrationTaskShowParameters>
  | LocalNodeRequest<"runtime.probe", RuntimeProbeParameters>
  | LocalNodeRequest<"session.create", SessionCreateParameters>
  | LocalNodeRequest<"session.events.list", SessionEventsListParameters>
  | LocalNodeRequest<"session.inbox.ack", SessionInboxAckParameters>
  | LocalNodeRequest<"session.inbox.check", SessionInboxCheckParameters>
  | LocalNodeRequest<"session.list", SessionListParameters>
  | LocalNodeRequest<"session.message.send", SessionMessageSendParameters>
  | LocalNodeRequest<"session.show", SessionShowParameters>
  | LocalNodeRequest<"session.start", SessionStartParameters>
  | LocalNodeRequest<
      "terminal.controller.acquire",
      LiveTerminalControllerAcquireParameters
    >
  | LocalNodeRequest<
      "terminal.controller.release",
      LiveTerminalControllerReleaseParameters
    >
  | LocalNodeRequest<
      "terminal.controller.renew",
      LiveTerminalControllerRenewParameters
    >
  | LocalNodeRequest<
      "terminal.controller.request",
      LiveTerminalControllerRequestParameters
    >
  | LocalNodeRequest<
      "terminal.controller.request.show",
      LiveTerminalControllerRequestShowParameters
    >
  | LocalNodeRequest<"terminal.create", TerminalCreateParameters>
  | LocalNodeRequest<"terminal.events.list", TerminalEventsListParameters>
  | LocalNodeRequest<"terminal.input.write", LiveTerminalWriteParameters>
  | LocalNodeRequest<"terminal.list", TerminalListParameters>
  | LocalNodeRequest<
      "terminal.mutation.reconcile",
      LiveTerminalReconcileParameters
    >
  | LocalNodeRequest<
      "terminal.observer.attach",
      LiveTerminalObserverAttachParameters
    >
  | LocalNodeRequest<
      "terminal.observer.check",
      LiveTerminalObserverCheckParameters
    >
  | LocalNodeRequest<
      "terminal.observer.detach",
      LiveTerminalObserverDetachParameters
    >
  | LocalNodeRequest<
      "terminal.observer.resync",
      LiveTerminalObserverResyncParameters
    >
  | LocalNodeRequest<"terminal.read", TerminalReadParameters>
  | LocalNodeRequest<"terminal.session.close", LiveTerminalCloseParameters>
  | LocalNodeRequest<"terminal.session.delete", LiveTerminalDeleteParameters>
  | LocalNodeRequest<"terminal.session.resize", LiveTerminalResizeParameters>
  | LocalNodeRequest<"terminal.session.restart", LiveTerminalRestartParameters>
  | LocalNodeRequest<"terminal.session.signal", LiveTerminalSignalParameters>
  | LocalNodeRequest<"terminal.show", TerminalShowParameters>
  | LocalNodeRequest<"turn.interrupt", TurnInterruptParameters>
  | LocalNodeRequest<"turn.send", TurnSendParameters>
  | LocalNodeRequest<"turn.show", TurnShowParameters>
  | LocalNodeRequest<"voice.pi.relay", VoicePiRelayParameters>
  | LocalNodeRequest<
      "voice.pi.relay.preview",
      VoicePiRelayPreviewParameters
    >
  | LocalNodeRequest<
      "voice.pi.relay.reconcile",
      VoicePiRelayReconcileParameters
    >
  | LocalNodeRequest<"workspace.context.show", WorkspaceContextShowParameters>
  | LocalNodeRequest<
      "workspace.execution.configure",
      WorkspaceExecutionConfigureParameters
    >
  | LocalNodeRequest<
      "workspace.execution.show",
      WorkspaceExecutionShowParameters
    >
  | LocalNodeRequest<"workspace.list", WorkspaceListParameters>
  | LocalNodeRequest<
      "workspace.membership.attach",
      WorkspaceMembershipAttachParameters
    >
  | LocalNodeRequest<
      "workspace.repository.attach",
      WorkspaceRepositoryAttachParameters
    >
  | LocalNodeRequest<"workspace.select", WorkspaceSelectParameters>
  | LocalNodeRequest<"workspace.show", WorkspaceShowParameters>;

const localNodeRequestPayloadSchemaInferred = makeEffectRuntimeSchema(
  localNodeRequestPayloadEffectSchema,
);
const localNodeRequestPayloadSchemaFacade: RuntimeSchema<LocalNodeRequestPayload> =
  localNodeRequestPayloadSchemaInferred;
const localNodeRequestPayloadSchemaExact: typeof localNodeRequestPayloadSchemaInferred =
  localNodeRequestPayloadSchemaFacade;
export const localNodeRequestPayloadSchema: RuntimeSchema<LocalNodeRequestPayload> =
  localNodeRequestPayloadSchemaExact;

export type LocalNodeRequestChannel = "control" | "ordinary";

type AssertExact<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : never
  : never;

export const localNodeRequestMethodCatalogMatchesPayload: AssertExact<
  LocalNodeRequestMethod,
  LocalNodeRequestPayload["method"]
> = true;

const localNodeControlRequestMethods = new Set<LocalNodeRequestMethod>(
  LOCAL_NODE_CONTROL_REQUEST_METHODS,
);
const ordinaryRequestMethods = new Set(
  LOCAL_NODE_REQUEST_METHODS.filter(
    (method) => !localNodeControlRequestMethods.has(method),
  ),
);

export const localNodeRequestChannel = (
  request: LocalNodeRequestPayload,
): LocalNodeRequestChannel =>
  ordinaryRequestMethods.has(request.method) ? "ordinary" : "control";

export type LocalNodeRequestEnvelope =
  ProtocolRequestEnvelope<LocalNodeRequestPayload>;

const localNodeRequestEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeRequestEnvelopeEffectSchema,
);
const localNodeRequestEnvelopeSchemaFacade: RuntimeSchema<LocalNodeRequestEnvelope> =
  localNodeRequestEnvelopeSchemaInferred;
const localNodeRequestEnvelopeSchemaExact: typeof localNodeRequestEnvelopeSchemaInferred =
  localNodeRequestEnvelopeSchemaFacade;
export const localNodeRequestEnvelopeSchema: RuntimeSchema<LocalNodeRequestEnvelope> =
  localNodeRequestEnvelopeSchemaExact;

export const localNodeAuthenticationSchema = makeEffectRuntimeSchema(
  localNodeAuthenticationEffectSchema,
);
export const localNodeTokenSchema = makeEffectRuntimeSchema(
  localNodeTokenEffectSchema,
);
export const localNodeInvocationAuthenticationSchema = makeEffectRuntimeSchema(
  localNodeInvocationAuthenticationEffectSchema,
);
export type LocalNodeInvocationAuthentication = InferRuntimeSchema<
  typeof localNodeInvocationAuthenticationSchema
>;

export type LocalNodeAuthenticatedRequest = {
  readonly authentication: InferRuntimeSchema<
    typeof localNodeAuthenticationSchema
  >;
  readonly invocationAuthentication?: LocalNodeInvocationAuthentication;
  readonly request: LocalNodeRequestEnvelope;
};

const localNodeAuthenticatedRequestSchemaInferred = makeEffectRuntimeSchema(
  localNodeAuthenticatedRequestEffectSchema,
);
const localNodeAuthenticatedRequestSchemaFacade: RuntimeSchema<LocalNodeAuthenticatedRequest> =
  localNodeAuthenticatedRequestSchemaInferred;
const localNodeAuthenticatedRequestSchemaExact: typeof localNodeAuthenticatedRequestSchemaInferred =
  localNodeAuthenticatedRequestSchemaFacade;
export const localNodeAuthenticatedRequestSchema: RuntimeSchema<LocalNodeAuthenticatedRequest> =
  localNodeAuthenticatedRequestSchemaExact;

export const localNodeStatusResultSchema = makeEffectRuntimeSchema(
  localNodeStatusResultEffectSchema,
);
export type LocalNodeStatusResult = InferRuntimeSchema<
  typeof localNodeStatusResultSchema
>;

export const localNodeShutdownResultSchema = makeEffectRuntimeSchema(
  localNodeShutdownResultEffectSchema,
);
export type LocalNodeShutdownResult = InferRuntimeSchema<
  typeof localNodeShutdownResultSchema
>;

export const monitorBootstrapCreateResultSchema = makeEffectRuntimeSchema(
  monitorBootstrapCreateResultEffectSchema,
);
export type MonitorBootstrapCreateResult = InferRuntimeSchema<
  typeof monitorBootstrapCreateResultSchema
>;

export type LocalNodeSuccessResult =
  | ExecutionRelocationApplyResult
  | ExecutionRelocationPlanResult
  | ExecutionRelocationReconcileResult
  | ExecutionRelocationShowResult
  | ExecutionResult
  | ExecutionWorktreeSuccessResult
  | InstalledHarnessListResult
  | IntegrationAuthorizationResult
  | InvocationContextResult
  | LocalNodeShutdownResult
  | LocalNodeStatusResult
  | MonitorBootstrapCreateResult
  | OrchestrationResult
  | ProjectWorkspaceResult
  | ProviderPoolListResult
  | ReceiptGetResult
  | ReceiptListResult
  | RuntimeProbeResult
  | SessionResult
  | TerminalResult
  | TurnResult
  | VoicePiRelayPreviewResult
  | VoicePiRelayReconcileResult
  | VoicePiRelayResult;

const localNodeSuccessResultSchemaInferred = makeEffectRuntimeSchema(
  localNodeSuccessResultEffectSchema,
);
const localNodeSuccessResultSchemaFacade: RuntimeSchema<LocalNodeSuccessResult> =
  localNodeSuccessResultSchemaInferred;
const localNodeSuccessResultSchemaExact: typeof localNodeSuccessResultSchemaInferred =
  localNodeSuccessResultSchemaFacade;
export const localNodeSuccessResultSchema: RuntimeSchema<LocalNodeSuccessResult> =
  localNodeSuccessResultSchemaExact;

type LocalNodeSuccessEnvelope = Omit<
  ProtocolEnvelope<{
    readonly ok: true;
    readonly result: LocalNodeSuccessResult;
  }>,
  "kind"
> & { readonly kind: "response" };

type LocalNodeErrorEnvelope = Omit<
  ProtocolEnvelope<{
    readonly error: ProtocolError;
    readonly ok: false;
  }>,
  "kind"
> & { readonly kind: "response" };

const localNodeSuccessEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeSuccessEnvelopeEffectSchema,
);
const localNodeSuccessEnvelopeSchemaFacade: RuntimeSchema<LocalNodeSuccessEnvelope> =
  localNodeSuccessEnvelopeSchemaInferred;
const localNodeSuccessEnvelopeSchemaExact: typeof localNodeSuccessEnvelopeSchemaInferred =
  localNodeSuccessEnvelopeSchemaFacade;
export const localNodeSuccessEnvelopeSchema: RuntimeSchema<LocalNodeSuccessEnvelope> =
  localNodeSuccessEnvelopeSchemaExact;
export type LocalNodeResponseEnvelope =
  LocalNodeErrorEnvelope | LocalNodeSuccessEnvelope;

const localNodeResponseEnvelopeSchemaInferred = makeEffectRuntimeSchema(
  localNodeResponseEnvelopeEffectSchema,
);
const localNodeResponseEnvelopeSchemaFacade: RuntimeSchema<LocalNodeResponseEnvelope> =
  localNodeResponseEnvelopeSchemaInferred;
const localNodeResponseEnvelopeSchemaExact: typeof localNodeResponseEnvelopeSchemaInferred =
  localNodeResponseEnvelopeSchemaFacade;
export const localNodeResponseEnvelopeSchema: RuntimeSchema<LocalNodeResponseEnvelope> =
  localNodeResponseEnvelopeSchemaExact;

export const localNodeEndpointSchema = makeEffectRuntimeSchema(
  localNodeEndpointEffectSchema,
);
export type LocalNodeEndpoint = InferRuntimeSchema<
  typeof localNodeEndpointSchema
>;

export const localNodeReadyRecordSchema = makeEffectRuntimeSchema(
  localNodeReadyRecordEffectSchema,
);
export type LocalNodeReadyRecord = InferRuntimeSchema<
  typeof localNodeReadyRecordSchema
>;

export const localNodeConnectionDescriptorSchema = makeEffectRuntimeSchema(
  localNodeConnectionDescriptorEffectSchema,
);
export type LocalNodeConnectionDescriptor = InferRuntimeSchema<
  typeof localNodeConnectionDescriptorSchema
>;

export {
  LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS,
  LOCAL_NODE_MAX_CONNECTIONS,
  LOCAL_NODE_MAX_FRAME_CHUNKS,
  LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES,
  LOCAL_NODE_TOKEN_LENGTH,
  MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
  MAX_LOCAL_NODE_STARTUP_RECORD_BYTES,
} from "./policy.js";
