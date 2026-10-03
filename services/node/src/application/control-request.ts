import type {
  LocalNodeRequestPayload,
  LocalNodeStatusResult,
  LocalNodeSuccessResult,
  SessionCreateResult,
} from "@maiaos/protocol";
import {
  isMaiaFeatureNodeHandlerMethod,
  type MaiaFeatureNodeHandlerMethod,
} from "@maiaos/protocol/feature-registry";
import type { InvocationSessionAttachment } from "@maiaos/protocol/invocation-context-candidate";
import { Effect } from "effect";

import type { AdminMonitorService } from "../admin-monitor/index.js";
import type { AgentDefinitionResolver } from "../agent/index.js";
import {
  type ApprovalRequest,
  type ApprovalService,
  executeApprovalRequest,
  isApprovalRequest,
} from "../approval/index.js";
import {
  type ConnectionRequest,
  type ConnectionUsageService,
  executeConnectionRequest,
  type GatewayModelsService,
  isConnectionRequest,
  type VendorCliService,
} from "../connection/index.js";
import {
  type DiscoveryServices,
  executeDiscoveryRequest,
  isDiscoveryRequest,
  requireAdoptedSessionResumable,
} from "../discovery/index.js";
import {
  executeExecutionRequest,
  type ExecutionCommandRunner,
  type ExecutionFileReader,
  type ExecutionRequest,
  ExecutionSelection,
  type ExecutionWorktreeGitAdapter,
} from "../execution/index.js";
import {
  attemptPlacementRequestDigest,
  sessionPlacementRequestDigest,
} from "../execution/storage/index.js";
import {
  executeHarnessRequest,
  type HarnessRequestServices,
} from "../harness/application/index.js";
import type { CodexRuntimeProbeService } from "../harness/codex/index.js";
import type { ExecutorRuntimes } from "../harness/conversation/index.js";
import type { InstalledHarnessScannerService } from "../harness/installed/index.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/index.js";
import { makePiRpcRuntimeProbeService } from "../harness/pi-rpc/index.js";
import {
  executeHoldRequest,
  type HoldRequest,
  isHoldRequest,
} from "../hold/index.js";
import {
  executeIntegrationAuthorizationRequest,
  type IntegrationAuthorizationApplication,
} from "../integration-authorization/index.js";
import {
  executeInteractionRequest,
  type InteractionRequest,
  isInteractionRequest,
} from "../interaction/index.js";
import {
  type InvocationAttachmentContextResolver,
  type InvocationAttachmentResolver,
  showAuthenticatedClientContext,
} from "../invocation-context/index.js";
import { executeOrchestrationRequest } from "../orchestration/index.js";
import {
  executePortLeaseRequest,
  isPortLeaseRequest,
  type PortLeaseRequest,
  type PortLeaseService,
} from "../port-lease/index.js";
import {
  executePresentationRequest,
  isPresentationRequest,
} from "../presentation/index.js";
import {
  executeProjectMetadataRequest,
  executeProjectWorkspaceContainerRequest,
  executeProjectWorkspaceRequest,
} from "../project-workspace/application/index.js";
import {
  isContainerRequest,
  isProjectMetadataRequest,
} from "../project-workspace/contract/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import {
  executeProviderRequest,
  type ProviderPoolService,
} from "../provider/index.js";
import {
  executeRemoteNodeRequest,
  isRemoteNodeRequest,
  type RemoteNodeJobs,
  type RemoteNodeRequest,
} from "../remote/registry/index.js";
import {
  executeRunLedgerRequest,
  isRunLedgerRequest,
  type RunLedgerRequest,
} from "../run-ledger/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import type { ProcessResourceManagerService } from "../runtime/process/resource/contract/index.js";
import {
  createSessionRequest,
  endStoppedSessionRuntime,
  executeSessionRequest,
  type SessionCreator,
  type SessionRequestServices,
} from "../session/application/index.js";
import type { SessionWorktreeService } from "../session/index.js";
import {
  sessionInboxAckRequestDigest,
  sessionMessageRequestDigest,
} from "../session/storage/mailbox/index.js";
import { executeTurnRequest } from "../session/turn/application/index.js";
import {
  executeProjectGuardRequest,
  isProjectGuardRequest,
} from "../session-guard/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import {
  type ActivatedLiveTerminalRequest,
  executeLiveTerminalRequest,
  executeTerminalRequest,
} from "../terminal/application/index.js";
import type { LiveTerminalRuntimeService } from "../terminal/live/index.js";
import type {
  VoiceOrchestratorService,
  VoicePiRelayEffect,
} from "../voice/index.js";

import { NODE_FEATURE_HANDLERS } from "./feature-handlers.js";

type LocalControlRequest = Exclude<
  LocalNodeRequestPayload,
  { readonly method: "node.shutdown" | "node.status" }
>;

type SessionControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      | "session.archive"
      | "session.create"
      | "session.diff"
      | "session.events.list"
      | "session.list"
      | "session.observe"
      | "session.resume"
      | "session.show"
      | "session.spawn"
      | "session.start"
      | "session.stop";
  }
>;

type SessionMailboxControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      "session.inbox.ack" | "session.inbox.check" | "session.message.send";
  }
>;

type TurnControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method: "turn.interrupt" | "turn.send" | "turn.show" | "turn.wait";
  }
>;

type VoiceControlRequest = Extract<
  LocalControlRequest,
  { readonly method: MaiaFeatureNodeHandlerMethod<"voice"> }
>;

type TerminalCreateControlRequest = Extract<
  LocalControlRequest,
  { readonly method: "terminal.create" }
>;

type LegacyTerminalCreateControlRequest = Omit<
  TerminalCreateControlRequest,
  "parameters"
> & {
  readonly parameters: Exclude<
    TerminalCreateControlRequest["parameters"],
    { readonly mode: "interactive" }
  >;
};

type LiveTerminalCreateControlRequest = Omit<
  TerminalCreateControlRequest,
  "parameters"
> & {
  readonly parameters: Extract<
    TerminalCreateControlRequest["parameters"],
    { readonly mode: "interactive" }
  >;
};

type LegacyTerminalQueryControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      | "terminal.events.list"
      | "terminal.list"
      | "terminal.read"
      | "terminal.show";
  }
>;

type TerminalControlRequest =
  LegacyTerminalCreateControlRequest | LegacyTerminalQueryControlRequest;

type LiveTerminalControlRequest =
  | Exclude<
      Extract<LocalControlRequest, { readonly method: `terminal.${string}` }>,
      LegacyTerminalQueryControlRequest | TerminalCreateControlRequest
    >
  | LiveTerminalCreateControlRequest;

export type ControlServices = {
  /** Worker approvals a person answers; absent where no worker raises them. */
  readonly approvals?: ApprovalService;
  readonly codex: CodexRuntimeProbeService;
  readonly connectionUsage?: ConnectionUsageService;
  readonly database: NodeDatabaseResource;
  readonly definitions?: AgentDefinitionResolver["Service"];
  /** Native session stores; absent in Nodes built without discovery. */
  readonly discovery?: Omit<DiscoveryServices, "database">;
  readonly execution: ExecutionSelection["Service"];
  readonly executionCommand?: ExecutionCommandRunner["Service"];
  readonly executionFileReader?: ExecutionFileReader["Service"];
  readonly executionWorktree?: ExecutionWorktreeGitAdapter["Service"];
  readonly executors?: ExecutorRuntimes;
  readonly gatewayModels?: GatewayModelsService;
  readonly installedHarnesses: InstalledHarnessScannerService;
  readonly invocationAttachment?: InvocationAttachmentResolver;
  readonly invocationAttachmentContext?: InvocationAttachmentContextResolver;
  readonly maiaVersion: string;
  readonly manager?: ProcessResourceManagerService;
  readonly monitor: AdminMonitorService;
  readonly pi?: PiManagedRuntimeService;
  readonly portLeases?: PortLeaseService;
  readonly profile: string;
  readonly providerPools?: ProviderPoolService;
  /** Remote installs and removals this Node runs; absent where it runs none. */
  readonly remoteNodes?: RemoteNodeJobs;
  readonly runtimeDirectory: string;
  readonly sessionWorktrees?: SessionWorktreeService;
  readonly stateDirectory?: string;
  readonly status?: Effect.Effect<LocalNodeStatusResult, NodeRuntimeError>;
  readonly terminal: LiveTerminalRuntimeService;
  /** The installed vendor CLIs; absent in Nodes built without vendors. */
  readonly vendorCli?: VendorCliService;
  readonly voiceOrchestrator?: VoiceOrchestratorService;
  readonly voicePiRelay?: VoicePiRelayEffect["Service"];
};

const isSessionRequest = (
  request: LocalControlRequest,
): request is SessionControlRequest =>
  request.method === "session.archive" ||
  request.method === "session.create" ||
  request.method === "session.diff" ||
  request.method === "session.events.list" ||
  request.method === "session.list" ||
  request.method === "session.observe" ||
  request.method === "session.resume" ||
  request.method === "session.show" ||
  request.method === "session.spawn" ||
  request.method === "session.start" ||
  request.method === "session.stop";

const isSessionMailboxRequest = (
  request: LocalControlRequest,
): request is SessionMailboxControlRequest =>
  request.method === "session.inbox.ack" ||
  request.method === "session.inbox.check" ||
  request.method === "session.message.send";

const isTurnRequest = (
  request: LocalControlRequest,
): request is TurnControlRequest =>
  request.method === "turn.interrupt" ||
  request.method === "turn.send" ||
  request.method === "turn.show" ||
  request.method === "turn.wait";

const isVoiceRequest = (
  request: LocalControlRequest,
): request is VoiceControlRequest =>
  isMaiaFeatureNodeHandlerMethod("voice", request.method);

const isTerminalRequest = (
  request: LocalControlRequest,
): request is TerminalControlRequest =>
  (request.method === "terminal.create" && !("mode" in request.parameters)) ||
  request.method === "terminal.events.list" ||
  request.method === "terminal.list" ||
  request.method === "terminal.read" ||
  request.method === "terminal.show";

type UnavailableLiveTerminalRequest = Exclude<
  LiveTerminalControlRequest,
  ActivatedLiveTerminalRequest
>;

const unavailableLiveTerminalMethodList = [
  "terminal.controller.renew",
  "terminal.mutation.reconcile",
  "terminal.observer.attach",
  "terminal.observer.check",
  "terminal.observer.detach",
  "terminal.observer.resync",
  "terminal.session.delete",
  "terminal.session.restart",
] as const satisfies readonly UnavailableLiveTerminalRequest["method"][];

type MissingLiveTerminalMethod = Exclude<
  UnavailableLiveTerminalRequest["method"],
  (typeof unavailableLiveTerminalMethodList)[number]
>;
type ExhaustiveLiveTerminalMethod = MissingLiveTerminalMethod extends never
  ? UnavailableLiveTerminalRequest["method"]
  : never;
const exactUnavailableLiveTerminalMethodList: readonly ExhaustiveLiveTerminalMethod[] =
  unavailableLiveTerminalMethodList;
const unavailableLiveTerminalMethods = new Set<LocalControlRequest["method"]>(
  exactUnavailableLiveTerminalMethodList,
);

const isUnavailableLiveTerminalRequest = (
  request: LocalControlRequest,
): request is UnavailableLiveTerminalRequest =>
  unavailableLiveTerminalMethods.has(request.method);

const activatedLiveTerminalMethods = new Set<LocalControlRequest["method"]>([
  "terminal.controller.acquire",
  "terminal.controller.release",
  "terminal.controller.request",
  "terminal.controller.request.show",
  "terminal.input.write",
  "terminal.session.close",
  "terminal.session.resize",
  "terminal.session.signal",
]);

const isActivatedLiveTerminalRequest = (
  request: LocalControlRequest,
): request is ActivatedLiveTerminalRequest =>
  request.method === "terminal.create"
    ? "mode" in request.parameters
    : activatedLiveTerminalMethods.has(request.method);

const isInvocationContextRequest = (
  request: LocalControlRequest,
): request is Extract<
  LocalControlRequest,
  { readonly method: "context.show" }
> => request.method === "context.show";

const isIntegrationAuthorizationRequest = (
  request: LocalControlRequest,
): request is Extract<
  LocalControlRequest,
  { readonly method: `integration.${string}` }
> => request.method.startsWith("integration.");

const isOrchestrationRequest = (
  request: LocalControlRequest,
): request is Extract<
  LocalControlRequest,
  { readonly method: `run.${string}` }
> => request.method.startsWith("run.");

const isProviderRequest = (
  request: LocalControlRequest,
): request is Extract<
  LocalControlRequest,
  { readonly method: "provider.pool.list" }
> => request.method === "provider.pool.list";

const isExecutionRequest = (
  request: LocalControlRequest,
): request is ExecutionRequest =>
  request.method === "execution.catalog.get" ||
  request.method === "execution.command.run" ||
  request.method === "execution.file.read" ||
  request.method === "execution.checkpoint.create" ||
  request.method === "execution.checkpoint.show" ||
  request.method === "execution.placement.create" ||
  request.method === "execution.placement.show" ||
  request.method === "execution.relocation.apply" ||
  request.method === "execution.relocation.plan" ||
  request.method === "execution.relocation.reconcile" ||
  request.method === "execution.relocation.show" ||
  request.method === "execution.worktree.create" ||
  request.method === "execution.worktree.import" ||
  request.method === "execution.worktree.reconcile" ||
  request.method === "execution.worktree.remove.apply" ||
  request.method === "execution.worktree.remove.plan" ||
  request.method === "execution.worktree.status" ||
  request.method === "workspace.execution.configure" ||
  request.method === "workspace.execution.show";

const sessionRuntime = (services: ControlServices) => ({
  maiaVersion: services.maiaVersion,
  runtimeDirectory: services.runtimeDirectory,
  ...(services.stateDirectory === undefined
    ? {}
    : { stateDirectory: services.stateDirectory }),
});

const sessionRequestServices = (
  services: ControlServices,
  inspector: RepositoryInspector["Service"],
): SessionRequestServices => ({
  database: services.database,
  inspector,
  runtime: sessionRuntime(services),
  ...(services.definitions === undefined
    ? {}
    : { definitions: services.definitions }),
  ...(services.executors === undefined
    ? {}
    : { executors: services.executors }),
  ...(services.pi === undefined ? {} : { pi: services.pi }),
  ...(services.providerPools === undefined
    ? {}
    : { providerPools: services.providerPools }),
  ...(services.sessionWorktrees === undefined
    ? {}
    : { worktrees: services.sessionWorktrees }),
});

const executeSessionControlRequest = Effect.fn("LocalControl.executeSession")(
  function* (
    services: ControlServices,
    request: SessionControlRequest,
  ): Effect.fn.Return<
    LocalNodeSuccessResult,
    NodeRuntimeError,
    RepositoryInspector
  > {
    if (request.method === "session.resume" && services.discovery !== undefined)
      yield* requireAdoptedSessionResumable(
        { ...services.discovery, database: services.database },
        request.parameters.sessionId,
      );
    const inspector = yield* RepositoryInspector;
    return yield* executeSessionRequest(
      sessionRequestServices(services, inspector),
      request,
    );
  },
);

/** A Session's own credential creates a child; the Node stamps its actor and parent. */
export const executeChildSessionCreate = Effect.fn(
  "LocalControl.executeChildSessionCreate",
)(function* (
  services: ControlServices,
  request: Extract<
    SessionControlRequest,
    { readonly method: "session.create" }
  >,
  creator: SessionCreator,
): Effect.fn.Return<
  SessionCreateResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  const inspector = yield* RepositoryInspector;
  return yield* createSessionRequest(
    sessionRequestServices(services, inspector),
    request,
    creator,
  );
});

const rejectUnavailableLiveTerminalMethod = Effect.fn(
  "LocalControl.rejectUnavailableLiveTerminalMethod",
)((method: LiveTerminalControlRequest["method"]) =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      `The live Terminal method ${method} is not release-enabled by this node.`,
    ),
  ),
);

const rejectUnavailableLiveTerminalRequest = (
  request: LiveTerminalControlRequest,
) => rejectUnavailableLiveTerminalMethod(request.method);

const executeTurnControlRequest = Effect.fn("LocalControl.executeTurn")(
  function* (
    services: ControlServices,
    request: TurnControlRequest,
  ): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
    return yield* executeTurnRequest(
      {
        database: services.database,
        ...(services.executors === undefined
          ? {}
          : { executors: services.executors }),
        ...(services.pi === undefined ? {} : { pi: services.pi }),
      },
      request,
    );
  },
);

type RegistryControlRequest = Exclude<
  LocalControlRequest,
  {
    readonly method:
      | "context.show"
      | "harness.installed.list"
      | "monitor.bootstrap.create"
      | "runtime.probe"
      | `approval.${string}`
      | `connection.${string}`
      | `integration.${string}`
      | `interaction.${string}`
      | `node.remote.${string}`
      | `port.lease.${string}`
      | `presentation.${string}`
      | `project.guard.${string}`
      | `run.ledger.${string}`
      | DiscoveryControlRequest["method"];
  }
>;

const placementApplication = (database: NodeDatabaseResource) => ({
  createExecutionPlacement: (
    parameters: Extract<
      ExecutionRequest,
      { readonly method: "execution.placement.create" }
    >["parameters"],
  ) =>
    database.createExecutionPlacement({
      actorId: "actor_local_user",
      parameters,
      requestDigest:
        "sessionId" in parameters
          ? sessionPlacementRequestDigest(parameters)
          : attemptPlacementRequestDigest(parameters),
    }),
  showExecutionPlacement: database.showExecutionPlacement,
});

const executionCandidates = (services: ControlServices) => ({
  ...(services.executionCommand === undefined
    ? {}
    : { command: services.executionCommand }),
  ...(services.executionFileReader === undefined
    ? {}
    : { fileReader: services.executionFileReader }),
  ...(services.executionWorktree === undefined
    ? {}
    : { worktree: services.executionWorktree }),
  placement: placementApplication(services.database),
  relocation: {
    applyExecutionRelocation: services.database.applyExecutionRelocation,
    planExecutionRelocation: services.database.planExecutionRelocation,
    reconcileExecutionRelocation:
      services.database.reconcileExecutionRelocation,
    showExecutionRelocation: services.database.showExecutionRelocation,
  },
});

const rejectSessionMailboxRequest = (): Effect.Effect<
  never,
  NodeRuntimeError
> =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      "Attached Session mailboxes are not source-enabled by this node.",
    ),
  );

const attachedMailboxUnavailable = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    makeNodeRuntimeError(
      "authentication_failed",
      "The Invocation attachment is invalid or unavailable.",
    ),
  );

type SessionMailboxOwner = Pick<
  InvocationSessionAttachment,
  "sessionId" | "workspaceId"
>;

const mailboxOwner = (
  attachment: InvocationSessionAttachment,
): SessionMailboxOwner => ({
  sessionId: attachment.sessionId,
  workspaceId: attachment.workspaceId,
});

const executeSessionMailboxSend = (
  database: NodeDatabaseResource,
  owner: SessionMailboxOwner,
  request: Extract<
    SessionMailboxControlRequest,
    { readonly method: "session.message.send" }
  >,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> =>
  database.sendSessionMessage({
    actorId: "actor_local_user",
    parameters: request.parameters,
    requestDigest: sessionMessageRequestDigest({
      parameters: request.parameters,
      senderSessionId: owner.sessionId,
      workspaceId: owner.workspaceId,
    }),
    senderSessionId: owner.sessionId,
    workspaceId: owner.workspaceId,
  });

const executeSessionMailboxAck = (
  database: NodeDatabaseResource,
  owner: SessionMailboxOwner,
  request: Extract<
    SessionMailboxControlRequest,
    { readonly method: "session.inbox.ack" }
  >,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> =>
  database.acknowledgeSessionDelivery({
    actorId: "actor_local_user",
    parameters: request.parameters,
    requestDigest: sessionInboxAckRequestDigest({
      parameters: request.parameters,
      sessionId: owner.sessionId,
      workspaceId: owner.workspaceId,
    }),
    sessionId: owner.sessionId,
    workspaceId: owner.workspaceId,
  });

const executeSessionMailboxOperation = (
  database: NodeDatabaseResource,
  attachment: InvocationSessionAttachment,
  request: SessionMailboxControlRequest,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  const owner = mailboxOwner(attachment);
  if (request.method === "session.message.send")
    return executeSessionMailboxSend(database, owner, request);
  if (request.method === "session.inbox.check")
    return database.checkSessionInbox({
      parameters: request.parameters,
      ...owner,
    });
  return executeSessionMailboxAck(database, owner, request);
};

const executeAttachedSessionMailboxRequest = Effect.fn(
  "LocalControl.executeAttachedSessionMailbox",
)(function* (
  services: ControlServices,
  request: SessionMailboxControlRequest,
  credential: Uint8Array,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const resolver = services.invocationAttachment;
  if (resolver === undefined) return yield* rejectSessionMailboxRequest();
  const attachment = yield* resolver(credential);
  if (!attachment.allowedActions.includes(request.method))
    return yield* attachedMailboxUnavailable();
  return yield* executeSessionMailboxOperation(
    services.database,
    attachment,
    request,
  );
});

const executeExecutionControlRequest = (
  services: ControlServices,
  request: ExecutionRequest,
) =>
  executeExecutionRequest(request, executionCandidates(services)).pipe(
    Effect.provideService(ExecutionSelection, services.execution),
  );

const executeVoiceControlRequest = (
  services: ControlServices,
  request: VoiceControlRequest,
) =>
  request.method === "voice.pi.relay" && services.voicePiRelay === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "The Pi voice relay service is unavailable.",
        ),
      )
    : NODE_FEATURE_HANDLERS.voice(
        {
          database: services.database,
          ...(services.voiceOrchestrator === undefined
            ? {}
            : { orchestrator: services.voiceOrchestrator }),
          ...(services.voicePiRelay === undefined
            ? {}
            : { relay: services.voicePiRelay }),
        },
        request,
      );

const executeProviderControlRequest = (
  services: ControlServices,
  request: Extract<
    LocalControlRequest,
    { readonly method: "provider.pool.list" }
  >,
) =>
  services.providerPools === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "The Maia provider pool service is unavailable.",
        ),
      )
    : executeProviderRequest(services.providerPools, request);

/** A `stop` hold ends the runtimes of the Sessions its transaction stopped. */
const executeHoldControlRequest = (
  services: ControlServices,
  request: HoldRequest,
) =>
  executeHoldRequest(
    {
      database: services.database,
      endSessionRuntime: (sessionId) =>
        endStoppedSessionRuntime(services, sessionId),
    },
    request,
  );

type InfrastructureRequest = Extract<
  Exclude<
    RegistryControlRequest,
    {
      readonly method:
        `session.agent-permission.${string}` | `workspace.execution.${string}`;
    }
  >,
  {
    readonly method:
      | `container.${string}`
      | `hold.${string}`
      | `project.${string}`
      | `receipt.${string}`
      | `session.${string}`
      | `terminal.${string}`
      | `workspace.${string}`;
  }
>;

const executeInfrastructureRequest = Effect.fn(
  "LocalControl.executeInfrastructure",
)(function* (
  services: ControlServices,
  request: InfrastructureRequest,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  if (isSessionRequest(request))
    return yield* executeSessionControlRequest(services, request);
  if (isHoldRequest(request))
    return yield* executeHoldControlRequest(services, request);
  if (isSessionMailboxRequest(request))
    return yield* rejectSessionMailboxRequest();
  if (isTerminalRequest(request))
    return yield* executeTerminalRequest(services.database, request);
  if (isActivatedLiveTerminalRequest(request))
    return yield* executeLiveTerminalRequest(services.terminal, request);
  if (isUnavailableLiveTerminalRequest(request))
    return yield* rejectUnavailableLiveTerminalRequest(request);
  if (isProjectMetadataRequest(request))
    return yield* executeProjectMetadataRequest(services.database, request);
  if (isContainerRequest(request))
    return yield* executeProjectWorkspaceContainerRequest(
      services.database,
      request,
    );
  return yield* executeProjectWorkspaceRequest(services.database, request);
});

const executeRegistryRequest = Effect.fn("LocalControl.executeRegistry")(
  function* (
    services: ControlServices,
    request: RegistryControlRequest,
  ): Effect.fn.Return<
    LocalNodeSuccessResult,
    NodeRuntimeError,
    RepositoryInspector
  > {
    if (request.method === "session.agent-permission.preview")
      return yield* services.database.previewAgentPermission({
        actorId: "actor_local_user",
        parameters: request.parameters,
      });
    if (request.method === "session.agent-permission.confirm")
      return yield* services.database.confirmAgentPermission({
        actorId: "actor_local_user",
        parameters: request.parameters,
      });
    if (isExecutionRequest(request))
      return yield* executeExecutionControlRequest(services, request);
    if (isOrchestrationRequest(request))
      return yield* executeOrchestrationRequest(services.database, request);
    if (isProviderRequest(request))
      return yield* executeProviderControlRequest(services, request);
    if (isTurnRequest(request))
      return yield* executeTurnControlRequest(services, request);
    if (isVoiceRequest(request))
      return yield* executeVoiceControlRequest(services, request);
    return yield* executeInfrastructureRequest(services, request);
  },
);

const integrationAuthorizationApplication = (
  services: ControlServices,
): Effect.Effect<IntegrationAuthorizationApplication, NodeRuntimeError> =>
  services.manager === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Integration authorization is not source-enabled by this node.",
        ),
      )
    : Effect.succeed({
        ...(services.stateDirectory === undefined
          ? {}
          : {
              claudeCode: {
                pathValue: process.env.PATH ?? "",
                stateDirectory: services.stateDirectory,
              },
            }),
        database: services.database,
        installedHarnesses: services.installedHarnesses,
        manager: services.manager,
      });

const harnessRequestServices = (
  services: ControlServices,
): HarnessRequestServices => {
  const manager = services.manager;
  return {
    get codex() {
      return services.codex;
    },
    get installed() {
      return services.installedHarnesses;
    },
    ...(manager === undefined
      ? {}
      : {
          piRpc: makePiRpcRuntimeProbeService({
            database: services.database,
            installedHarnesses: services.installedHarnesses,
            manager,
          }),
        }),
  };
};

const harnessRequestContext = (
  services: ControlServices,
  commandId: string,
) => ({
  commandId,
  get maiaVersion() {
    return services.maiaVersion;
  },
  get workingDirectory() {
    return services.runtimeDirectory;
  },
});

const executeIntegrationControlRequest = Effect.fn(
  "LocalControl.executeIntegration",
)(function* (
  services: ControlServices,
  request: Extract<
    LocalControlRequest,
    { readonly method: `integration.${string}` }
  >,
  commandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  return yield* executeIntegrationAuthorizationRequest(
    yield* integrationAuthorizationApplication(services),
    request,
    commandId,
  );
});

const executeHarnessControlRequest = (
  services: ControlServices,
  request: Extract<
    LocalControlRequest,
    { readonly method: "harness.installed.list" | "runtime.probe" }
  >,
  commandId: string,
) =>
  executeHarnessRequest(
    harnessRequestServices(services),
    harnessRequestContext(services, commandId),
    request,
  );

export type LocalControlCommandContext = {
  readonly commandId: string;
  readonly invocationCredential?: Uint8Array;
};

const attachedContextUnavailable = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "authentication_failed",
      "The Invocation attachment is invalid or unavailable.",
    ),
  );

const executeInvocationContextRequest = (
  services: ControlServices,
  request: LocalControlRequest,
  invocationCredential?: Uint8Array,
): Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError> => {
  if (!isInvocationContextRequest(request)) return attachedContextUnavailable();
  if (invocationCredential === undefined)
    return showAuthenticatedClientContext(services.profile);
  return services.invocationAttachmentContext === undefined
    ? attachedContextUnavailable()
    : services.invocationAttachmentContext(invocationCredential);
};

type NonContextControlRequest = Exclude<
  LocalControlRequest,
  {
    readonly method:
      | "context.show"
      | "discovery.sessions.list"
      | "session.adopt.confirm"
      | "session.adopt.preview"
      | "session.history.read"
      | `approval.${string}`
      | `connection.${string}`
      | `interaction.${string}`
      | `node.remote.${string}`
      | `port.lease.${string}`
      | `presentation.${string}`
      | `run.ledger.${string}`;
  }
>;
const executeNonContextRequest = (
  services: ControlServices,
  request: NonContextControlRequest,
  context: LocalControlCommandContext,
) => {
  const { commandId, invocationCredential } = context;
  if (isSessionMailboxRequest(request)) {
    if (invocationCredential === undefined)
      return services.invocationAttachment === undefined
        ? rejectSessionMailboxRequest()
        : attachedMailboxUnavailable();
    return executeAttachedSessionMailboxRequest(
      services,
      request,
      invocationCredential,
    );
  }
  if (request.method === "monitor.bootstrap.create")
    return services.monitor.createBootstrap;
  if (isIntegrationAuthorizationRequest(request))
    return executeIntegrationControlRequest(services, request, commandId);
  if (
    request.method === "harness.installed.list" ||
    request.method === "runtime.probe"
  )
    return executeHarnessControlRequest(services, request, commandId);
  if (isProjectGuardRequest(request))
    return executeProjectGuardRequest(services.database, request);
  return executeRegistryRequest(services, request);
};

type DiscoveryControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      | "discovery.sessions.list"
      | "session.adopt.confirm"
      | "session.adopt.preview"
      | "session.history.read";
  }
>;

const executeDiscoveryControlRequest = (
  services: ControlServices,
  request: DiscoveryControlRequest,
  invocationCredential?: Uint8Array,
) =>
  services.discovery === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "command_not_implemented",
          "Session discovery is unavailable on this Node.",
        ),
      )
    : executeDiscoveryRequest(
        {
          ...services.discovery,
          database: services.database,
          profile: services.profile,
        },
        request,
        invocationCredential,
      );

type OperatorRecordRequest =
  | ApprovalRequest
  | ConnectionRequest
  | DiscoveryControlRequest
  | InteractionRequest
  | PortLeaseRequest
  | RemoteNodeRequest
  | RunLedgerRequest;

const isOperatorRecordRequest = (
  request: LocalControlRequest,
): request is OperatorRecordRequest =>
  isApprovalRequest(request) ||
  isDiscoveryRequest(request) ||
  isInteractionRequest(request) ||
  isConnectionRequest(request) ||
  isPortLeaseRequest(request) ||
  isRemoteNodeRequest(request) ||
  isRunLedgerRequest(request);

const executeRemoteNodeControlRequest = (
  services: ControlServices,
  request: RemoteNodeRequest,
  invocationCredential?: Uint8Array,
) =>
  executeRemoteNodeRequest(
    {
      ...(services.remoteNodes === undefined
        ? {}
        : { jobs: services.remoteNodes }),
      profile: services.profile,
      store: services.database.remoteNodes,
    },
    request,
    invocationCredential,
  );

/** Setup approves executables through the same integration path as `maia integration`. */
const connectionServices = (services: ControlServices) => {
  const vendorCli = services.vendorCli;
  if (vendorCli === undefined) return services;
  return {
    ...services,
    systemSetup: {
      integration: (
        request: Parameters<typeof executeIntegrationControlRequest>[1],
        commandId: string,
      ) => executeIntegrationControlRequest(services, request, commandId),
      vendorCli,
    },
  };
};

const executeConnectionControlRequest = (
  services: ControlServices,
  request: ConnectionRequest,
  invocationCredential?: Uint8Array,
) =>
  executeConnectionRequest(
    connectionServices(services),
    request,
    invocationCredential,
  );
type ControlResult = Effect.Effect<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
>;

/** Operator record domains share one authentication gate before storage. */
const executeOperatorRecordRequest = (
  services: ControlServices,
  request: OperatorRecordRequest,
  invocationCredential?: Uint8Array,
): ControlResult => {
  if (isDiscoveryRequest(request))
    return executeDiscoveryControlRequest(
      services,
      request,
      invocationCredential,
    );
  if (isApprovalRequest(request))
    return executeApprovalRequest(services, request, invocationCredential);
  if (isPortLeaseRequest(request))
    return executePortLeaseRequest(services, request, invocationCredential);
  if (isRunLedgerRequest(request))
    return executeRunLedgerRequest(services, request, invocationCredential);
  if (isRemoteNodeRequest(request))
    return executeRemoteNodeControlRequest(
      services,
      request,
      invocationCredential,
    );
  return isConnectionRequest(request)
    ? executeConnectionControlRequest(services, request, invocationCredential)
    : executeInteractionRequest(services, request, invocationCredential);
};

const normalizeCommandContext = (
  context: LocalControlCommandContext | string,
): LocalControlCommandContext =>
  typeof context === "string" ? { commandId: context } : context;

export const executeLocalControlRequest = Effect.fn(
  "LocalControl.executeRequest",
)(function* (
  services: ControlServices,
  request: LocalControlRequest,
  rawContext: LocalControlCommandContext | string,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  const context = normalizeCommandContext(rawContext);
  if (isPresentationRequest(request))
    return yield* executePresentationRequest(
      services,
      request,
      context.invocationCredential,
    );
  if (isInvocationContextRequest(request))
    return yield* executeInvocationContextRequest(
      services,
      request,
      context.invocationCredential,
    );
  if (isOperatorRecordRequest(request))
    return yield* executeOperatorRecordRequest(
      services,
      request,
      context.invocationCredential,
    );
  return yield* executeNonContextRequest(services, request, context);
});
