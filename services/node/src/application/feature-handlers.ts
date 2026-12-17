import { homedir } from "node:os";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  EXECUTOR_IDS,
  type LocalNodeRequestPayload,
  type LocalNodeSuccessResult,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureNodeHandler,
  type MaiaFeatureNodeHandlerMethod,
} from "@maiaos/protocol/feature-registry";
import { Effect, Option, Queue } from "effect";

import { executeAgentsRequest } from "../agents/index.js";
import { executeApprovalRequest } from "../approval/index.js";
import {
  type DelegateSessions,
  executeDelegateRequest,
} from "../board/delegate/index.js";
import { executeBoardRequest } from "../board/index.js";
import { executeBrowserRequest } from "../browser/index.js";
import {
  connectionAccountsDirectory,
  type ConnectionRequest,
  executeConnectionRequest,
  startHarnessAutoUpdate,
} from "../connection/index.js";
import {
  adoptionGuardOf,
  executeDiscoveryRequest,
  requireAdoptedSessionResumable,
} from "../discovery/index.js";
import { executeEditorRequest } from "../editor/index.js";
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
  listSourceControlRepositories,
  readSourceControlStatus,
} from "../github/host/index.js";
import {
  executeGithubRequest,
  executeGithubRequestAs,
  type GithubRequestServices,
} from "../github/index.js";
import { executeGoalRequest, type GoalSteer } from "../goal/index.js";
import {
  executeHarnessRequest,
  type HarnessRequestServices,
} from "../harness/application/index.js";
import { makePiRpcRuntimeProbeService } from "../harness/pi-rpc/index.js";
import { executeHoldRequest } from "../hold/index.js";
import { executeInboxRequest } from "../inbox/index.js";
import {
  executeIntegrationAuthorizationRequest,
  type IntegrationAuthorizationApplication,
} from "../integration-authorization/index.js";
import {
  executeInteractionRequest,
  type InteractionRequest,
} from "../interaction/index.js";
import { showAuthenticatedClientContext } from "../invocation-context/index.js";
import { executeMcpServersRequest } from "../mcp-servers/index.js";
import { executeMigrationRequest } from "../migration/index.js";
import { executeNodeSnapshotRequest } from "../node-snapshot/index.js";
import { executeOrchestrationRequest } from "../orchestration/index.js";
import { executePairingRequest } from "../pairing/index.js";
import { executePortLeaseRequest } from "../port-lease/index.js";
import { executePresentationRequest } from "../presentation/index.js";
import { executePrincipalRequest } from "../principal/index.js";
import { executeProjectInstructionsRequest } from "../project-instructions/index.js";
import { executeProjectKnowledgeRequest } from "../project-knowledge/index.js";
import { executeProjectLinksRequest } from "../project-links/index.js";
import {
  executeProjectPageRequest,
  withLiveBlocks,
} from "../project-page/index.js";
import {
  executeProjectMetadataRequest,
  executeProjectWorkspaceContainerRequest,
  executeProjectWorkspaceRequest,
} from "../project-workspace/application/index.js";
import { discoverProjects } from "../project-workspace/discovery/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import { executeProviderRequest } from "../provider/index.js";
import { executeReachRequest } from "../reach/index.js";
import { executeReferenceRequest } from "../reference/index.js";
import { sshRemoteCommand } from "../remote/command/index.js";
import { remotePlatformLayer } from "../remote/index.js";
import {
  executeRemoteNodeRequest,
  type RemoteNodeRequest,
} from "../remote/registry/index.js";
import { readHostListing } from "../remote/update/index.js";
import { executeRoutineRequest } from "../routine/index.js";
import { executeRunLedgerRequest } from "../run-ledger/index.js";
import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  callerAdmits,
  CallerOperations,
} from "../runtime/node-api/request/index.js";
import { executeSecretRequest } from "../secret/index.js";
import {
  createSessionRequest,
  endStoppedSessionRuntime,
  executeCheckpointRequest,
  executeSessionMailboxRequest,
  executeSessionRequest,
  isSessionCheckpointRequest,
  isSessionTriageRequest,
  launchStartDirectory,
  resumeSessionRequest,
  type SessionMailboxRequest,
  type SessionRequestServices,
  startSessionRequest,
  triageSessionRequest,
  withPersonTriage,
} from "../session/application/index.js";
import {
  executeSessionBackgroundRequest,
  type SessionBackgroundRequest,
  type SessionBackgroundServices,
} from "../session/background/index.js";
import {
  confirmationOfSentCommand,
  executeSessionCommandRequest,
  mirrorGoalCommands,
} from "../session/command/index.js";
import {
  startKeptAnswers,
  startKeptSettledWakes,
} from "../session/kept-answer/index.js";
import { startParentWakes } from "../session/parent-wake/application/index.js";
import {
  makeBridgeChildReader,
  startRemoteChildWakes,
} from "../session/parent-wake/remote/index.js";
import {
  queueMessageNotice,
  queueSelfWake,
} from "../session/self-wake/index.js";
import { executeSpawnCapsRequest } from "../session/spawn-caps/index.js";
import { executeSupervisionRequest } from "../session/supervision/index.js";
import {
  executeTurnRequest,
  type TurnRequestServices,
  wakeSessionQueue,
} from "../session/turn/application/index.js";
import { executeProjectGuardRequest } from "../session-guard/index.js";
import { executeShipRequest, type ShipLink } from "../ship/index.js";
import { executeSkillsSyncRequest } from "../skills-sync/index.js";
import type { NodeDatabaseResource } from "../storage/database/index.js";
import { executeTeamWorkspaceRequest } from "../team-workspace/index.js";
import {
  type ActivatedLiveTerminalRequest,
  executeLiveTerminalRequest,
  executeTerminalRequest,
} from "../terminal/application/index.js";
import { executeTriggerRequest } from "../trigger/index.js";
import { executeVoiceRequest } from "../voice/index.js";
import { executeWebhooksRequest } from "../webhooks/index.js";

import type {
  ControlServices,
  LocalControlCommandContext,
  LocalControlRequest,
} from "./control-services.js";
import { executeNodeUpdateRequest } from "./node-update-request.js";
import { sendResume, type SessionWake } from "./send-resume/index.js";
import {
  sessionToolReads,
  showSessionToolsAsOperator,
} from "./session-request.js";
import { executeSessionTools } from "./session-tools/index.js";

/** The requests one registered handler serves, as the registry names them. */
export type FeatureControlRequest<THandler extends MaiaFeatureNodeHandler> =
  Extract<
    LocalNodeRequestPayload,
    { readonly method: MaiaFeatureNodeHandlerMethod<THandler> }
  >;

/**
 * An application adapter: the whole control context in, the authoritative
 * executor's result out. It keeps the caller's command ID and attached
 * credential, selects the executor's services and applies the guards the
 * executor needs before it runs.
 */
type FeatureAdapter<THandler extends MaiaFeatureNodeHandler> = (
  services: ControlServices,
  request: FeatureControlRequest<THandler>,
  context: LocalControlCommandContext,
) => Effect.Effect<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
>;

type NodeFeatureHandlerTable = {
  readonly [THandler in MaiaFeatureNodeHandler]: FeatureAdapter<THandler>;
};

const unavailable = (message: string) =>
  Effect.fail(makeNodeRuntimeError("command_not_implemented", message));

const sessionRuntime = (services: ControlServices) => ({
  maiaVersion: services.maiaVersion,
  runtimeDirectory: services.runtimeDirectory,
  ...(services.stateDirectory === undefined
    ? {}
    : { stateDirectory: services.stateDirectory }),
});

/** What a Session's launch writes: its worktree and the synced Skills it gets. */
const sessionFilesOf = (services: ControlServices) => ({
  ...(services.sessionWorktrees === undefined
    ? {}
    : { worktrees: services.sessionWorktrees }),
  ...(services.skillsSync === undefined
    ? {}
    : { syncedSkills: services.skillsSync.sessionSkills }),
});

const sessionLaunchDirectory = Effect.fn("Session.settingsLaunchDirectory")(
  function* (
    database: ControlServices["database"],
    inspector: RepositoryInspector["Service"],
    sessionId: string,
  ) {
    const activation = yield* database.readSessionActivation(sessionId);
    if (activation === undefined) return;
    const start = yield* launchStartDirectory({ inspector }, activation);
    return start?.path ?? activation.workingDirectory;
  },
);

const openedSessionModel = Effect.fn("Session.settingsOpenedModel")(function* (
  services: ControlServices,
  sessionId: string,
) {
  if (services.executors === undefined) return;
  const runtime = yield* services.executors.runtime(EXECUTOR_IDS.codex);
  if (runtime.openedModelOf === undefined) return;
  const opened = yield* runtime.openedModelOf(sessionId);
  if (opened === undefined) return;
  if (opened.model === undefined)
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The running Session did not report its model. Select a model or an explicit effort.",
      ),
    );
  return opened.model;
});

const sessionModelDefaultsOf = (
  services: ControlServices,
  inspector: RepositoryInspector["Service"],
) => {
  const verify = services.connectionUsage?.verifyModelDefault;
  return verify === undefined
    ? {}
    : {
        verifyModelDefault: (
          connectionId: string,
          model: string | undefined,
          sessionId: string,
        ) =>
          Effect.gen(function* () {
            const connection =
              yield* services.database.readConnection(connectionId);
            const effectiveModel =
              model ?? (yield* openedSessionModel(services, sessionId));
            const cwd =
              effectiveModel === undefined
                ? yield* sessionLaunchDirectory(
                    services.database,
                    inspector,
                    sessionId,
                  )
                : undefined;
            yield* verify(connection, effectiveModel, cwd);
          }),
      };
};

export const sessionRequestServices = (
  services: ControlServices,
  inspector: RepositoryInspector["Service"],
): SessionRequestServices => ({
  ...adoptionGuardOf(services.discovery, services.database),
  ...(services.headroom === undefined ? {} : { headroom: services.headroom }),
  ...(services.hostPlacement === undefined
    ? {}
    : { hostPlacement: services.hostPlacement }),
  database: services.database,
  inspector,
  runtime: sessionRuntime(services),
  ...(services.definitions === undefined
    ? {}
    : { definitions: services.definitions }),
  ...(services.executors === undefined
    ? {}
    : { executors: services.executors }),
  ...(services.hostAuthority === undefined
    ? {}
    : { hostAuthority: services.hostAuthority }),
  ...(services.pi === undefined ? {} : { pi: services.pi }),
  ...(services.providerPools === undefined
    ? {}
    : { providerPools: services.providerPools }),
  queueWake: (sessionId) => queueSelfWake(services, sessionId),
  ...sessionFilesOf(services),
  ...sessionModelDefaultsOf(services, inspector),
});

type SessionControlRequest = FeatureControlRequest<"session">;

/** Resuming an adopted Session first proves its native session idle (D-078). */
const requireResumable = (services: ControlServices, sessionId: string) =>
  services.discovery === undefined
    ? Effect.void
    : requireAdoptedSessionResumable(
        { ...services.discovery, database: services.database },
        sessionId,
      );

const withWorktreePath = Effect.fn("LocalControl.sessionWorktreePath")(
  function* (session: SessionRequestServices, request: SessionControlRequest) {
    if (request.method !== "session.show") return session;
    const caller = yield* CallerOperations;
    const { includeContextBreakdown, includeWorktreePath } = request.parameters;
    const isOp =
      caller.kind === "operator" ||
      (caller.kind === "role" && caller.role === "operator");
    return {
      ...session,
      ...(includeWorktreePath === true && isOp && session.worktrees
        ? { readWorktreePath: session.worktrees.path }
        : {}),
      ...(includeContextBreakdown === true &&
      callerAdmits(caller, "session.show")
        ? { readContextBreakdown: session.database.readSessionContextBreakdown }
        : {}),
    };
  },
);

/** A checkpoint request as the local person, over the store and any coding Session's checkpoints. */
const checkpointRequest = (
  services: ControlServices,
  request: Parameters<typeof executeCheckpointRequest>[1],
) =>
  executeCheckpointRequest(
    {
      actorId: "actor_local_user",
      database: services.database,
      ...(services.sessionWorktrees === undefined
        ? {}
        : { checkpoints: services.sessionWorktrees.checkpoints }),
    },
    request,
  );

export const executeSessionControlRequest = Effect.fn(
  "LocalControl.executeSession",
)(function* (
  services: ControlServices,
  request: SessionControlRequest,
): Effect.fn.Return<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> {
  if (
    request.method === "session.tools.set.preview" ||
    request.method === "session.tools.set.confirm"
  )
    return yield* executeSessionTools(services.database, request, (sessionId) =>
      wakeSessionQueue(turnRequestServices(services), sessionId),
    );
  if (isSessionTriageRequest(request))
    return yield* triageSessionRequest(services.database, request);
  if (isSessionCheckpointRequest(request))
    return yield* checkpointRequest(services, request);
  if (request.method === "session.resume")
    yield* requireResumable(services, request.parameters.sessionId);
  const inspector = yield* RepositoryInspector;
  const session = sessionRequestServices(services, inspector);
  const result = yield* executeSessionRequest(
    yield* withWorktreePath(session, request),
    request,
  );
  return yield* withPersonTriage(services.database, result);
});

/** The resume that precedes a turn, with the Node's own proof for a local orchestrator's child. */
export const resumeBeforeTurn =
  (services: ControlServices, sessions: SessionRequestServices) =>
  (
    request: Parameters<typeof resumeSessionRequest>[1],
    actor: Parameters<typeof resumeSessionRequest>[2],
  ) =>
    requireResumable(services, request.parameters.sessionId).pipe(
      Effect.andThen(
        resumeSessionRequest(
          { ...sessions, inferResumeParent: true },
          request,
          actor,
        ),
      ),
    );

/** The resume or start a send to a Session that does not run makes first. */
const sessionWake =
  (
    services: ControlServices,
    inspector: RepositoryInspector["Service"],
  ): SessionWake =>
  (request, actorId, usageLimitTurnId) => {
    const sessions = {
      ...sessionRequestServices(services, inspector),
      woken: true,
    };
    return request.method === "session.resume"
      ? resumeBeforeTurn(services, sessions)(
          request,
          usageLimitTurnId === undefined
            ? actorId
            : { actorId, usageLimitTurnId },
        ).pipe(Effect.asVoid)
      : Effect.asVoid(startSessionRequest(sessions, request, actorId));
  };

/** A person's or a parent's turn services: a send resumes a Session that does not run. */
export const sendingTurnServices = (services: ControlServices) =>
  Effect.gen(function* () {
    const inspector = yield* RepositoryInspector;
    return {
      ...turnRequestServices(services),
      resumeForSend: sendResume(
        services.database,
        sessionWake(services, inspector),
      ),
    } satisfies TurnRequestServices;
  });

export const turnRequestServices = (
  services: ControlServices,
): TurnRequestServices => ({
  database: services.database,
  ...(services.executors === undefined
    ? {}
    : { executors: services.executors }),
  ...(services.memoryHeadroom === undefined
    ? {}
    : { memoryHeadroom: services.memoryHeadroom }),
  ...(services.pi === undefined ? {} : { pi: services.pi }),
});

/**
 * Wakes an opted-in parent Session each time a turn of one of its children
 * ends (SELF-3), for the life of the caller's scope: through the same turn
 * path as every client, after each journal commit. The Node reads a child
 * on another Node over the bridge its registered Node opens, and a
 * read that finds a wake nudges the sender.
 */
export const startParentWake = (services: ControlServices) =>
  Effect.gen(function* () {
    const nudges = yield* Queue.dropping<true>(1);
    const reader = yield* makeBridgeChildReader({
      hostLayer: sshRemoteCommand,
      platform: remotePlatformLayer,
      store: services.database.remoteNodes,
    });
    yield* Effect.forkScoped(
      startParentWakes(
        { ...turnRequestServices(services), database: services.database },
        services.database.observationCommits,
        Queue.take(nudges),
      ),
    );
    yield* Effect.forkScoped(
      startRemoteChildWakes(
        { database: services.database, reader },
        Queue.offer(nudges, true).pipe(Effect.asVoid),
        services.database.observationCommits,
      ),
    );
  });

/**
 * Hands a person's answer to a kept question its worker did not ask again to
 * the Session, and wakes a Session whose kept request settled, for the life of
 * the Node's scope.
 */
export const startKeptAnswerDelivery = (services: ControlServices) => {
  const kept = {
    ...turnRequestServices(services),
    database: services.database,
  };
  return Effect.forkScoped(
    startKeptAnswers(kept, services.database.observationCommits),
  ).pipe(
    Effect.andThen(Effect.forkScoped(startKeptSettledWakes(kept))),
    Effect.asVoid,
  );
};

/** Session commands read the Session's reported harness version beside what a turn needs. */
const executeSessionCommandControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"sessionCommand">,
) =>
  executeSessionCommandRequest(
    { ...turnRequestServices(services), database: services.database },
    request,
  );

/** A pause's interrupt of one turn, at the revision its Session stands at now: a turn before it may have moved it. */
const pauseInterrupt =
  (services: ControlServices) =>
  ({
    commandId,
    turnId,
  }: {
    readonly commandId: string;
    readonly turnId: string;
  }) =>
    services.database.showTurn(turnId).pipe(
      Effect.flatMap(({ turn }) =>
        services.database.showSession(turn.sessionId),
      ),
      Effect.flatMap(({ session }) =>
        executeTurnRequest(turnRequestServices(services), {
          method: "turn.interrupt",
          parameters: { commandId, expectedRevision: session.revision, turnId },
        }),
      ),
    );

/**
 * Hands a Session's running turn the goal a person or its parent changed,
 * through its executor's native steer, once per command ID. A Session with
 * no executor, no running turn or nothing due gets nothing; its next turn
 * leads with the goal.
 */
export const goalSteer =
  ({ database, executors }: ControlServices): GoalSteer =>
  (input) =>
    Effect.gen(function* () {
      const { session } = yield* database.showSession(input.sessionId);
      if (session.executor === undefined || executors === undefined) return;
      const runtime = yield* executors.runtime(session.executor.kind);
      yield* runtime.steerTurnContext?.(input) ?? Effect.void;
    });

/**
 * A Session's background jobs through the runtime hosting it here: its
 * executor's, or the Pi runtime of a Session with none.
 */
export const sessionBackgroundServices = (
  services: ControlServices,
): SessionBackgroundServices => ({
  database: services.database,
  runtimeOf: (sessionId) =>
    services.database
      .showSession(sessionId)
      .pipe(
        Effect.map(({ session }) =>
          session.executor === undefined
            ? services.pi
            : services.executors?.registrations.find(
                ({ id }) => id === session.executor?.kind,
              )?.runtime,
        ),
      ),
});

/** The person's actor, which the operator's receipts name. */
const OPERATOR_ACTOR_ID = "actor_local_user";

/** The operator's background-job requests, as the person. A Session alone marks its own jobs; an Invocation attachment stops none. */
const executeOperatorBackgroundRequest = (
  services: ControlServices,
  request: SessionBackgroundRequest,
  invocationCredential?: Uint8Array,
) => {
  if (request.method === "session.background.mark")
    return Effect.fail(
      makeNodeRuntimeError(
        SESSION_ROLE_DENIED_ERROR_CODE,
        "Only a Session marks its own background jobs, with its own credential.",
      ),
    );
  if (
    invocationCredential !== undefined &&
    request.method !== "session.background.list"
  )
    return Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "Only a person, or a parent Session with its own credential, stops a background job.",
      ),
    );
  return executeSessionBackgroundRequest(
    sessionBackgroundServices(services),
    OPERATOR_ACTOR_ID,
    request,
  );
};

const executeTurnControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"turn">,
) =>
  Effect.flatMap(sendingTurnServices(services), (turns) =>
    executeTurnRequest(turns, request),
  );

const voiceRequestServices = ({
  database,
  voiceOrchestrator,
  voicePiRelay,
}: ControlServices) => ({
  database,
  ...(voiceOrchestrator === undefined
    ? {}
    : { orchestrator: voiceOrchestrator }),
  ...(voicePiRelay === undefined ? {} : { relay: voicePiRelay }),
});

/** The Pi relay fails closed before the adapter reads any voice service. */
const executeVoiceControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"voice">,
) =>
  request.method === "voice.pi.relay" && services.voicePiRelay === undefined
    ? unavailable("The Pi voice relay service is unavailable.")
    : executeVoiceRequest(voiceRequestServices(services), request);

type InteractiveTerminalCreate = Extract<
  ActivatedLiveTerminalRequest,
  { readonly method: "terminal.create" }
>;

/** `terminal.create` with a `mode` opens a live Terminal; without one it stays a legacy record. */
const isInteractiveTerminalCreate = (
  request: FeatureControlRequest<"terminal">,
): request is InteractiveTerminalCreate =>
  request.method === "terminal.create" && "mode" in request.parameters;

/** The live runtime holds terminal output in memory, so it serves `terminal.read`. */
const executeTerminalControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"terminal">,
) => {
  if (request.method === "terminal.read") {
    return services.terminal.read(request.parameters);
  }
  if (request.method === "terminal.screen") {
    return services.terminal.screen(request.parameters);
  }
  if (request.method === "terminal.wait") {
    return services.terminal.wait(request.parameters);
  }
  return isInteractiveTerminalCreate(request)
    ? executeLiveTerminalRequest(services.terminal, request)
    : executeTerminalRequest(
        services.database,
        request,
        services.terminal.liveMetadata,
      );
};

const executeDiscoveryControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"discovery">,
  context: LocalControlCommandContext,
) =>
  services.discovery === undefined
    ? unavailable("Session discovery is unavailable on this Node.")
    : executeDiscoveryRequest(
        {
          ...services.discovery,
          database: services.database,
          ...(services.hostAuthority === undefined
            ? {}
            : { hostAuthority: services.hostAuthority }),
          profile: services.profile,
        },
        request,
        context.invocationCredential,
      );

export const executeRemoteNodeControlRequest = (
  services: ControlServices,
  request: RemoteNodeRequest,
  context: LocalControlCommandContext,
) =>
  executeRemoteNodeRequest(
    {
      ...(services.remoteNodes === undefined
        ? {}
        : { jobs: services.remoteNodes }),
      profile: services.profile,
      store: services.database.remoteNodes,
      updates: readHostListing(services.profile).pipe(
        Effect.provide(NodeFileSystem.layer),
      ),
    },
    request,
    context.invocationCredential,
  );

/** Where planning snapshots `claude` and reads the installed Codex's version. */
const executableSources = (
  services: ControlServices,
  pathValue: string,
): Pick<
  IntegrationAuthorizationApplication,
  "claudeCode" | "codexVersion"
> => ({
  ...(services.stateDirectory === undefined
    ? {}
    : { claudeCode: { pathValue, stateDirectory: services.stateDirectory } }),
  ...(services.vendorCli === undefined
    ? {}
    : { codexVersion: services.vendorCli.codexVersion }),
});

const integrationAuthorizationApplication = (
  services: ControlServices,
  pathValue: string = process.env.PATH ?? "",
): Effect.Effect<IntegrationAuthorizationApplication, NodeRuntimeError> =>
  services.manager === undefined
    ? unavailable(
        "Integration authorization is not source-enabled by this node.",
      )
    : Effect.succeed({
        ...executableSources(services, pathValue),
        database: services.database,
        installedHarnesses: services.installedHarnesses,
        manager: services.manager,
        onIntegrationStatusRead: (integration) => {
          const registration = services.executors?.registrations.find(
            (entry) => entry.id === integration,
          );
          return registration?.refreshAvailability?.() ?? Effect.void;
        },
        searchPath: pathValue,
      });

type IntegrationControlRequest = Extract<
  LocalControlRequest,
  { readonly method: `integration.${string}` }
>;

export const executeIntegrationControlRequest = Effect.fn(
  "LocalControl.executeIntegration",
)(function* (
  services: ControlServices,
  request: IntegrationControlRequest,
  commandId: string,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  return yield* executeIntegrationAuthorizationRequest(
    yield* integrationAuthorizationApplication(services),
    request,
    commandId,
  );
});

/** Setup approves executables through the same integration path as `maia integration`. */
const connectionServices = (services: ControlServices) => {
  const { availability, vendorCli } = services;
  if (vendorCli === undefined) return services;
  return {
    ...services,
    systemSetup: {
      ...(availability === undefined ? {} : { availability }),
      integration: (request: IntegrationControlRequest, commandId: string) =>
        executeIntegrationControlRequest(services, request, commandId),
      vendorCli,
    },
  };
};

/** Keeps each CLI whose policy is `auto` current, for the life of the caller's scope. */
export const startConnectionUpkeep = (services: ControlServices) =>
  startHarnessAutoUpdate(connectionServices(services));

export const executeConnectionControlRequest = (
  services: ControlServices,
  request: ConnectionRequest,
  context: LocalControlCommandContext,
) =>
  executeConnectionRequest(
    connectionServices(services),
    request,
    context.invocationCredential,
  );

export const executeInteractionControlRequest = (
  services: ControlServices,
  request: InteractionRequest,
  context: LocalControlCommandContext,
) => executeInteractionRequest(services, request, context.invocationCredential);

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

/** An Invocation credential that no attachment backs fails closed with one error. */
const attachmentUnavailable = (): Effect.Effect<never, NodeRuntimeError> =>
  Effect.fail(
    makeNodeRuntimeError(
      "authentication_failed",
      "The Invocation attachment is invalid or unavailable.",
    ),
  );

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

/** An operator attached to a Session acts as the operator in that Session's mailbox. */
const executeAttachedSessionMailboxRequest = Effect.fn(
  "LocalControl.executeAttachedSessionMailbox",
)(function* (
  services: ControlServices,
  request: SessionMailboxRequest,
  credential: Uint8Array,
): Effect.fn.Return<LocalNodeSuccessResult, NodeRuntimeError> {
  const resolver = services.invocationAttachment;
  if (resolver === undefined) return yield* rejectSessionMailboxRequest();
  const attachment = yield* resolver(credential);
  if (!attachment.allowedActions.includes(request.method))
    return yield* attachmentUnavailable();
  return yield* executeSessionMailboxRequest(
    {
      mailbox: services.database,
      notify: (recipientSessionId, messageId) =>
        queueMessageNotice(services, recipientSessionId, messageId),
    },
    {
      actorId: "actor_local_user",
      sessionId: attachment.sessionId,
      workspaceId: attachment.workspaceId,
    },
    request,
  );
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

const executeExecutionControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"execution">,
) =>
  executeExecutionRequest(request, executionCandidates(services)).pipe(
    Effect.provideService(ExecutionSelection, services.execution),
  );

const executeProviderControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"provider">,
) =>
  services.providerPools === undefined
    ? unavailable("The Maia provider pool service is unavailable.")
    : executeProviderRequest(services.providerPools, request);

/** A `stop` hold ends the runtimes of the Sessions its transaction stopped. */
const executeHoldControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"hold">,
) =>
  executeHoldRequest(
    {
      database: services.database,
      endSessionRuntime: (sessionId) =>
        endStoppedSessionRuntime(services, sessionId),
    },
    request,
  );

const executeHarnessControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"harness">,
  context: LocalControlCommandContext,
) =>
  executeHarnessRequest(
    harnessRequestServices(services),
    harnessRequestContext(services, context.commandId),
    request,
  );

/** `context.show` answers for the authenticated client, or for the attachment its credential names. */
const executeInvocationContextControlRequest = (
  services: ControlServices,
  _request: FeatureControlRequest<"invocationContext">,
  context: LocalControlCommandContext,
) => {
  if (context.invocationCredential === undefined)
    return showAuthenticatedClientContext(services.profile);
  return services.invocationAttachmentContext === undefined
    ? attachmentUnavailable()
    : services.invocationAttachmentContext(context.invocationCredential);
};

/** The Session mailbox of an Invocation attachment; without a credential the Node has no mailbox to offer. */
const executeSessionMailboxControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"sessionMailbox">,
  context: LocalControlCommandContext,
) => {
  if (context.invocationCredential !== undefined)
    return executeAttachedSessionMailboxRequest(
      services,
      request,
      context.invocationCredential,
    );
  return services.invocationAttachment === undefined
    ? rejectSessionMailboxRequest()
    : attachmentUnavailable();
};

const executeSessionAgentPermissionControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"sessionAgentPermission">,
) =>
  request.method === "session.agent-permission.preview"
    ? services.database.previewAgentPermission({
        actorId: "actor_local_user",
        parameters: request.parameters,
      })
    : services.database.confirmAgentPermission({
        actorId: "actor_local_user",
        parameters: request.parameters,
      });

/** The live Terminal methods this Node does not release-enable; the registry gives them no SDK operation. */
const rejectUnavailableTerminalControlRequest = (
  _services: ControlServices,
  request: FeatureControlRequest<"terminalUnavailable">,
) =>
  unavailable(
    `The live Terminal method ${request.method} is not release-enabled by this node.`,
  );

/**
 * What a GitHub request reaches: GitHub Connections keep each App key in its
 * own root beside the accounts' roots, and a host link's summary comes from
 * the Workspace code host read. None without a state directory.
 */
export const githubRequestServicesOf = (
  services: ControlServices,
): GithubRequestServices | undefined =>
  services.stateDirectory === undefined
    ? undefined
    : {
        accountsDirectory: connectionAccountsDirectory(services.stateDirectory),
        ...(services.prChecks === undefined
          ? {}
          : {
              checks: {
                ...services.prChecks,
                previewProofs: services.database.previewProofs,
              },
            }),
        ...(services.codeHostListing === undefined
          ? {}
          : { codeHost: services.codeHostListing }),
        database: services.database,
        ...(services.githubHost === undefined
          ? {}
          : { host: services.githubHost }),
        profile: services.profile,
        ...(services.secrets === undefined
          ? {}
          : { secrets: services.secrets }),
      };

const executeGithubControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"github">,
  context: LocalControlCommandContext,
) => {
  const github = githubRequestServicesOf(services);
  return github === undefined
    ? unavailable("This Node has no state directory for GitHub App keys.")
    : executeGithubRequest(github, request, context.invocationCredential);
};

/**
 * Links a shipped pull request to its Session as the person who shipped it;
 * a link that fails (an earlier one, a Node without GitHub storage) leaves
 * the ship standing and stays in the log.
 */
const shipLink =
  (github: GithubRequestServices | undefined): ShipLink =>
  ({ actorId, commandId, number, repository, sessionId }) =>
    github === undefined
      ? Effect.succeed(Option.none())
      : executeGithubRequestAs(github, actorId, {
          method: "pr.link",
          parameters: { commandId, number, repository, sessionId },
        }).pipe(
          Effect.map((result) =>
            result.method === "pr.link"
              ? Option.some(result.link.linkId)
              : Option.none(),
          ),
          Effect.catch((error) =>
            Effect.logWarning(
              "maia.node.ship_link_failed",
              new Map<string, unknown>([
                ["code", error.code],
                ["sessionId", sessionId],
              ]),
            ).pipe(Effect.as(Option.none())),
          ),
        );

/**
 * Shipping reads and writes the Session's worktree and the code host
 * through the host's `gh`; a Node without either refuses.
 */
const executeShipControlRequest = (
  services: ControlServices,
  request: FeatureControlRequest<"ship">,
  context: LocalControlCommandContext,
) =>
  services.githubHost === undefined || services.sessionWorktrees === undefined
    ? unavailable(
        "This Node ships no Session: it composes no code host reader through the host's gh, or no Session worktrees.",
      )
    : executeShipRequest(
        {
          profile: services.profile,
          services: {
            host: services.githubHost,
            link: shipLink(githubRequestServicesOf(services)),
            store: services.database.ship,
            worktrees: services.sessionWorktrees.ship,
          },
        },
        request,
        context.invocationCredential,
      );

/** The Node API answers `node.status` and `node.shutdown` before control dispatch, which never reaches this row. */
const executeNodeStatusControlRequest = () =>
  unavailable("The Node API answers node.status and node.shutdown itself.");

/**
 * A proposal a person confirms runs as that person through the same dispatch
 * as their own request (B4). The Node's lifecycle operations never run here.
 * A mutating Session command answers with its preview and waits for a
 * person: the approval is that person's confirmation, so the Node confirms
 * the preview through `session.command.confirm`, as the person's own command
 * does, and the command runs under its receipt.
 */
const runConfirmedProposal = (
  services: ControlServices,
  context: LocalControlCommandContext,
  inspector: RepositoryInspector["Service"],
) => {
  const run = (request: LocalNodeRequestPayload) =>
    request.method === "node.shutdown" || request.method === "node.status"
      ? unavailable("A bot cannot propose a Node lifecycle change.")
      : executeFeatureControlRequest(services, request, {
          commandId: context.commandId,
        }).pipe(Effect.provideService(RepositoryInspector, inspector));
  return (request: LocalNodeRequestPayload) =>
    Effect.flatMap(run(request), (result) => {
      const confirmation =
        confirmationOfSentCommand(result) ?? confirmationOfSuccessor(result);
      return confirmation === undefined
        ? Effect.succeed(result)
        : run(confirmation);
    });
};

/**
 * The confirmation of a fork, switch, ship or merge preview a person
 * approved: a Session proposed it, and the person's preview is what they
 * confirm. A confirmation repeats what the preview sealed, never what it read.
 */
const confirmationOfSuccessor = (
  result: LocalNodeSuccessResult,
): LocalNodeRequestPayload | undefined => {
  if (result.method === "pr.merge.preview")
    return {
      method: "pr.merge.confirm",
      parameters: mergeConfirmationOf(result),
    };
  if (result.method === "session.git.ship.preview")
    return {
      method: "session.git.ship.confirm",
      parameters: shipConfirmationOf(result),
    };
  if (result.method === "session.fork.preview") {
    const { method, path, proposal, ...parameters } = result;
    return { method: "session.fork.confirm", parameters };
  }
  if (result.method !== "session.switch.preview") return undefined;
  const {
    goalCarried: _goalCarried,
    method,
    path,
    proposal,
    ...parameters
  } = result;
  return { method: "session.switch.confirm", parameters };
};

type PreviewOf<TMethod extends LocalNodeSuccessResult["method"]> = Extract<
  LocalNodeSuccessResult,
  { readonly method: TMethod }
>;

const mergeConfirmationOf = ({
  commandId,
  headRevision,
  inputDigest,
  mergeMethod,
  number,
  proof,
  repository,
  validUntil,
}: PreviewOf<"pr.merge.preview">) => ({
  commandId,
  headRevision,
  inputDigest,
  mergeMethod,
  number,
  proof,
  repository,
  validUntil,
});

const shipConfirmationOf = ({
  body,
  commandId,
  draft,
  headRevision,
  inputDigest,
  message,
  proof,
  sessionId,
  title,
  tree,
  validUntil,
}: PreviewOf<"session.git.ship.preview">) => ({
  body,
  commandId,
  draft,
  headRevision,
  inputDigest,
  ...(message === undefined ? {} : { message }),
  proof,
  sessionId,
  title,
  tree,
  validUntil,
});

/** A delegation's Session create, as the confirming person, with the claim in its transaction. */
const delegateSessions = (
  sessions: SessionRequestServices,
): DelegateSessions => ({
  create: (parameters, creator) =>
    Effect.map(
      createSessionRequest(
        sessions,
        { method: "session.create", parameters },
        creator,
      ),
      ({ delivery, session }) => ({ delivery, id: session.id }),
    ),
});

/**
 * One context-preserving adapter per registered Node handler. Authentication
 * stays with the transport; each adapter forwards the attached credential to
 * executors that refuse or scope it, and fails closed when a service it
 * needs is not composed.
 */
export const NODE_FEATURE_HANDLERS: NodeFeatureHandlerTable = {
  agents: (services, request, context) =>
    executeAgentsRequest(services, request, context.invocationCredential),
  approval: (services, request, context) =>
    executeApprovalRequest(services, request, context.invocationCredential),
  board: (services, request, context) =>
    Effect.gen(function* () {
      const inspector = yield* RepositoryInspector;
      const delegation = {
        board: services.database.board,
        previewProofs: services.database.previewProofs,
        sessions: delegateSessions(sessionRequestServices(services, inspector)),
      };
      return yield* executeBoardRequest(
        {
          board: services.database.board,
          delegate: (caller, delegated) =>
            executeDelegateRequest(delegation, caller, delegated),
          profile: services.profile,
        },
        request,
        context.invocationCredential,
      );
    }),
  browser: (services, request, context) =>
    executeBrowserRequest(services, request, context.invocationCredential),
  connection: executeConnectionControlRequest,
  container: (services, request) =>
    executeProjectWorkspaceContainerRequest(services.database, request),
  discovery: executeDiscoveryControlRequest,
  editor: (services, request, context) =>
    executeEditorRequest(
      {
        database: services.database,
        platform: process.platform,
        profile: services.profile,
        ...(services.sessionWorktrees === undefined
          ? {}
          : { worktrees: services.sessionWorktrees }),
      },
      request,
      context.invocationCredential,
    ),
  events: (services, request) =>
    services.database.journalReader.read(request.parameters),
  execution: executeExecutionControlRequest,
  github: executeGithubControlRequest,
  goal: (services, request, context) =>
    executeGoalRequest(
      {
        database: services.database,
        interruptTurn: pauseInterrupt(services),
        mirrorGoal: (mirror) =>
          mirrorGoalCommands(
            { ...turnRequestServices(services), database: services.database },
            mirror,
          ),
        profile: services.profile,
        steerGoal: goalSteer(services),
      },
      request,
      context.invocationCredential,
    ),
  harness: executeHarnessControlRequest,
  hold: executeHoldControlRequest,
  inbox: (services, request, context) =>
    Effect.gen(function* () {
      const inspector = yield* RepositoryInspector;
      return yield* executeInboxRequest(
        {
          client: showAuthenticatedClientContext(services.profile),
          inbox: services.database.inbox,
          run: runConfirmedProposal(services, context, inspector),
        },
        request,
        context.invocationCredential,
      );
    }),
  integrationAuthorization: (services, request, context) =>
    executeIntegrationControlRequest(services, request, context.commandId),
  interaction: executeInteractionControlRequest,
  invocationContext: executeInvocationContextControlRequest,
  mcpServers: (services, request, context) =>
    executeMcpServersRequest(services, request, context.invocationCredential),
  migration: (services, request) =>
    executeMigrationRequest(
      {
        database: services.database,
        ...(services.executors === undefined
          ? {}
          : { executors: services.executors }),
      },
      request,
    ),
  monitor: (services) => services.monitor.createBootstrap,
  nodeSnapshot: (services, request, context) =>
    executeNodeSnapshotRequest(services, request, context.invocationCredential),
  nodeStatus: executeNodeStatusControlRequest,
  nodeUpdate: (services, request, context) =>
    executeNodeUpdateRequest(services, request, context.invocationCredential),
  pairing: (services, request, context) =>
    executePairingRequest(services, request, context.invocationCredential),
  portLease: (services, request, context) =>
    executePortLeaseRequest(services, request, context.invocationCredential),
  presentation: (services, request, context) =>
    executePresentationRequest(services, request, context.invocationCredential),
  principal: (services, request, context) =>
    executePrincipalRequest(services, request, context.invocationCredential),
  projectDiscovery: (services, request) =>
    discoverProjects(
      {
        home: homedir(),
        registeredRootKeys: services.database.listRepositoryRootKeys(),
      },
      request.parameters,
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  projectGuard: (services, request) =>
    executeProjectGuardRequest(services.database, request),
  projectInstructions: (services, request, context) =>
    executeProjectInstructionsRequest(
      {
        client: showAuthenticatedClientContext(services.profile),
        database: services.database,
      },
      request,
      context.invocationCredential,
    ),
  projectKnowledge: (services, request, context) =>
    executeProjectKnowledgeRequest(
      { database: services.database, profile: services.profile },
      request,
      context.invocationCredential,
    ),
  projectLinks: (services, request, context) =>
    executeProjectLinksRequest(
      {
        client: showAuthenticatedClientContext(services.profile),
        database: services.database,
      },
      request,
      context.invocationCredential,
    ).pipe(Effect.provide(NodeFileSystem.layer)),
  projectMetadata: (services, request) =>
    executeProjectMetadataRequest(services.database, request),
  projectPage: (services, request, context) =>
    executeProjectPageRequest(
      {
        client: showAuthenticatedClientContext(services.profile),
        database: services.database,
      },
      request,
      context.invocationCredential,
    ).pipe(
      Effect.flatMap(
        withLiveBlocks({
          read: (bound) =>
            Effect.flatMap(CallerOperations, (gate) =>
              callerAdmits(gate, bound.method)
                ? executeFeatureControlRequest(services, bound, context)
                : Effect.fail(
                    makeNodeRuntimeError(
                      SESSION_ROLE_DENIED_ERROR_CODE,
                      gate.kind === "unset"
                        ? `The Node does not know the caller's gate, so it refuses ${bound.method}.`
                        : `The caller's pairing role does not allow ${bound.method}.`,
                    ),
                  ),
            ),
        }),
      ),
    ),
  projectWorkspace: (services, request) =>
    executeProjectWorkspaceRequest(services.database, request),
  provider: executeProviderControlRequest,
  reach: (services, request, context) =>
    executeReachRequest(services, request, context.invocationCredential),
  reference: (services, request) =>
    executeReferenceRequest(services.database.references, request),
  remoteNode: executeRemoteNodeControlRequest,
  routine: (services, request) => executeRoutineRequest(services, request),
  run: (services, request) =>
    executeOrchestrationRequest(services.database, request),
  runLedger: (services, request, context) =>
    executeRunLedgerRequest(services, request, context.invocationCredential),
  secret: (services, request, context) =>
    executeSecretRequest(
      {
        client: showAuthenticatedClientContext(services.profile),
        records: services.database.secretRecords,
        ...(services.secrets === undefined ? {} : { store: services.secrets }),
      },
      request,
      context.invocationCredential,
    ),
  session: executeSessionControlRequest,
  sessionAgentPermission: executeSessionAgentPermissionControlRequest,
  sessionBackground: (services, request, context) =>
    executeOperatorBackgroundRequest(
      services,
      request,
      context.invocationCredential,
    ),
  sessionCommand: executeSessionCommandControlRequest,
  sessionMailbox: executeSessionMailboxControlRequest,
  sessionSpawnCaps: (services, request, context) =>
    executeSpawnCapsRequest(
      services.database,
      request,
      context.invocationCredential,
    ),
  sessionSupervision: (services, request, context) =>
    executeSupervisionRequest(
      services.database,
      request,
      context.invocationCredential,
    ),
  sessionTools: ({ database }, request) =>
    showSessionToolsAsOperator(sessionToolReads(database), request.parameters),
  ship: executeShipControlRequest,
  skillsSync: (services, request, context) =>
    executeSkillsSyncRequest(services, request, context.invocationCredential),
  sourceControl: ({ githubHost }, request) => {
    if (githubHost === undefined)
      return unavailable("Source-control reads are unavailable on this Node.");
    return request.method === "source-control.status"
      ? readSourceControlStatus(githubHost)
      : listSourceControlRepositories(githubHost, request.parameters);
  },
  teamWorkspace: (services, request) =>
    executeTeamWorkspaceRequest(services.teamWorkspace, request),
  terminal: executeTerminalControlRequest,
  terminalLive: (services, request) =>
    executeLiveTerminalRequest(services.terminal, request),
  terminalUnavailable: rejectUnavailableTerminalControlRequest,
  toolRules: ({ database }, request) =>
    database.toolRules.show(request.parameters.projectId),
  trigger: (services, request, context) =>
    executeTriggerRequest(
      { database: services.database, profile: services.profile },
      request,
      context.invocationCredential,
    ),
  turn: executeTurnControlRequest,
  voice: executeVoiceControlRequest,
  webhooks: (services, request, context) =>
    executeWebhooksRequest(services, request, context.invocationCredential),
  workspaceCodeHost: ({ codeHostListing }, request) => {
    if (codeHostListing === undefined)
      return unavailable("Code host reads are unavailable on this Node.");
    switch (request.method) {
      case "workspace.code-host.access.show":
        return codeHostListing.accessShow(request.parameters);
      case "workspace.code-host.issues.list":
        return codeHostListing.issues(request.parameters);
      case "workspace.code-host.pull-requests.list":
        return codeHostListing.pullRequests(request.parameters);
    }
  },
  workspaceGit: ({ sessionWorktrees }, request) => {
    if (sessionWorktrees === undefined)
      return unavailable("Workspace Git reads are unavailable on this Node.");
    return request.method === "workspace.branches.list"
      ? sessionWorktrees.branches(request.parameters)
      : sessionWorktrees.codeHost(request.parameters);
  },
};

const FEATURE_HANDLER_BY_METHOD: ReadonlyMap<string, MaiaFeatureNodeHandler> =
  new Map(
    MAIA_FEATURE_OPERATIONS.map(({ method, nodeHandler }) => [
      method,
      nodeHandler,
    ]),
  );

const dispatchFeature = <THandler extends MaiaFeatureNodeHandler>(
  handler: THandler,
  request: FeatureControlRequest<THandler>,
): ((
  services: ControlServices,
  context: LocalControlCommandContext,
) => ReturnType<FeatureAdapter<THandler>>) => {
  const adapter: FeatureAdapter<THandler> = NODE_FEATURE_HANDLERS[handler];
  return (services, context) => adapter(services, request, context);
};

/** Dispatches a request to the adapter its descriptor names. */
export const executeFeatureControlRequest = (
  services: ControlServices,
  request: LocalControlRequest,
  context: LocalControlCommandContext,
): Effect.Effect<
  LocalNodeSuccessResult,
  NodeRuntimeError,
  RepositoryInspector
> => {
  const handler = FEATURE_HANDLER_BY_METHOD.get(request.method);
  return handler === undefined
    ? unavailable(`No Node handler serves ${request.method}.`)
    : dispatchFeature(handler, request)(services, context);
};
