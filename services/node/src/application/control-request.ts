import type {
  LocalNodeSuccessResult,
  SessionCreateResult,
} from "@maiaos/protocol";
import type { InvocationSessionAttachment } from "@maiaos/protocol/invocation-context-candidate";
import { Effect } from "effect";

import {
  type ConnectionRequest,
  isConnectionRequest,
} from "../connection/index.js";
import {
  executeExecutionRequest,
  type ExecutionRequest,
  ExecutionSelection,
} from "../execution/index.js";
import {
  attemptPlacementRequestDigest,
  sessionPlacementRequestDigest,
} from "../execution/storage/index.js";
import {
  executeHarnessRequest,
  type HarnessRequestServices,
} from "../harness/application/index.js";
import { makePiRpcRuntimeProbeService } from "../harness/pi-rpc/index.js";
import {
  executeHoldRequest,
  type HoldRequest,
  isHoldRequest,
} from "../hold/index.js";
import {
  type InteractionRequest,
  isInteractionRequest,
} from "../interaction/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import { executeOrchestrationRequest } from "../orchestration/index.js";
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
import { executeProviderRequest } from "../provider/index.js";
import {
  isRemoteNodeRequest,
  type RemoteNodeRequest,
} from "../remote/registry/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  createSessionRequest,
  endStoppedSessionRuntime,
  type SessionCreator,
} from "../session/application/index.js";
import {
  sessionInboxAckRequestDigest,
  sessionMessageRequestDigest,
} from "../session/storage/mailbox/index.js";
import {
  executeProjectGuardRequest,
  isProjectGuardRequest,
} from "../session-guard/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";

import type {
  ControlServices,
  LocalControlCommandContext,
  LocalControlRequest,
} from "./control-services.js";
import {
  type DescribedControlRequest,
  executeConnectionControlRequest,
  executeFeatureControlRequest,
  executeIntegrationControlRequest,
  executeInteractionControlRequest,
  executeRemoteNodeControlRequest,
  executeSessionControlRequest,
  isDescribedControlRequest,
  sessionRequestServices,
} from "./feature-handlers.js";

export type {
  ControlServices,
  LocalControlCommandContext,
} from "./control-services.js";

/**
 * Requests without a feature descriptor. Described requests go through the
 * feature handler table; these keep their explicit routes until described.
 */
type UndescribedControlRequest = Exclude<
  LocalControlRequest,
  DescribedControlRequest
>;

type SessionMailboxControlRequest = Extract<
  LocalControlRequest,
  {
    readonly method:
      "session.inbox.ack" | "session.inbox.check" | "session.message.send";
  }
>;

const isSessionMailboxRequest = (
  request: LocalControlRequest,
): request is SessionMailboxControlRequest =>
  request.method === "session.inbox.ack" ||
  request.method === "session.inbox.check" ||
  request.method === "session.message.send";

/** Undescribed Terminal methods: the live ones this Node does not release-enable. */
type UnavailableLiveTerminalRequest = Extract<
  UndescribedControlRequest,
  { readonly method: `terminal.${string}` }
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

/** A Session's own credential creates a child; the Node stamps its actor and parent. */
export const executeChildSessionCreate = Effect.fn(
  "LocalControl.executeChildSessionCreate",
)(function* (
  services: ControlServices,
  request: Extract<LocalControlRequest, { readonly method: "session.create" }>,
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
)((method: UnavailableLiveTerminalRequest["method"]) =>
  Effect.fail(
    makeNodeRuntimeError(
      "command_not_implemented",
      `The live Terminal method ${method} is not release-enabled by this node.`,
    ),
  ),
);

const rejectUnavailableLiveTerminalRequest = (
  request: UnavailableLiveTerminalRequest,
) => rejectUnavailableLiveTerminalMethod(request.method);

type RegistryControlRequest = Exclude<
  NonContextControlRequest,
  {
    readonly method:
      | "harness.installed.list"
      | "monitor.bootstrap.create"
      | "runtime.probe"
      | `integration.${string}`
      | `project.guard.${string}`;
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
  if (request.method === "session.spawn")
    return yield* executeSessionControlRequest(services, request);
  if (isHoldRequest(request))
    return yield* executeHoldControlRequest(services, request);
  if (isSessionMailboxRequest(request))
    return yield* rejectSessionMailboxRequest();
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
    return yield* executeInfrastructureRequest(services, request);
  },
);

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

type OperatorRecordRequest = Extract<
  UndescribedControlRequest,
  ConnectionRequest | InteractionRequest | RemoteNodeRequest
>;

const isOperatorRecordRequest = (
  request: UndescribedControlRequest,
): request is OperatorRecordRequest =>
  isConnectionRequest(request) ||
  isInteractionRequest(request) ||
  isRemoteNodeRequest(request);

type NonContextControlRequest = Exclude<
  UndescribedControlRequest,
  OperatorRecordRequest | { readonly method: "context.show" }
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

type ControlResult = Effect.Effect<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
>;

/** Undescribed operator record methods share the described domains' adapters. */
const executeOperatorRecordRequest = (
  services: ControlServices,
  request: OperatorRecordRequest,
  context: LocalControlCommandContext,
): ControlResult => {
  if (isRemoteNodeRequest(request))
    return executeRemoteNodeControlRequest(services, request, context);
  return isConnectionRequest(request)
    ? executeConnectionControlRequest(services, request, context)
    : executeInteractionControlRequest(services, request, context);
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
  if (isDescribedControlRequest(request))
    return yield* executeFeatureControlRequest(services, request, context);
  if (isInvocationContextRequest(request))
    return yield* executeInvocationContextRequest(
      services,
      request,
      context.invocationCredential,
    );
  if (isOperatorRecordRequest(request))
    return yield* executeOperatorRecordRequest(services, request, context);
  return yield* executeNonContextRequest(services, request, context);
});
