import { randomBytes, randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { query as claudeQuery } from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node-shared/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  EXECUTOR_IDS,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
} from "@maiaos/protocol";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Scope,
} from "effect";
import { type ActorRefFrom, createActor } from "xstate";

import {
  type AdminMonitorService,
  makeAdminMonitorApplicationReads,
  makeAdminMonitorService,
  makeAdminMonitorSnapshotReader,
} from "../admin-monitor/index.js";
import {
  AgentDefinitionResolver,
  SHIPPED_AGENT_DEFINITIONS,
} from "../agent/index.js";
import {
  makeSkillsListService,
  type SkillsListService,
} from "../agents/index.js";
import { coordinatorAnswers } from "../approval/index.js";
import { defaultAdmissionCaps } from "../configuration/index.js";
import {
  connectionAccountsDirectory,
  gatewayHttpClientLayer,
  type HarnessInstallerService,
  makeConnectionUsageService,
  makeGatewayFileSecretStore,
  makeGatewayModelsService,
  makeHarnessInstaller,
  makeUpdateAvailability,
  makeVendorCliService,
  type UpdateAvailability,
  type VendorCliService,
} from "../connection/index.js";
import {
  adoptionGuardOf,
  claudeConfigRoot,
  type DiscoveryServices,
  makeCodexThreadStore,
  sdkClaudeSessionStore,
} from "../discovery/index.js";
import { startDriftSweep } from "../drift/index.js";
import { startEventPruner } from "../events/index.js";
import {
  ExecutionCommandRunner,
  ExecutionFileReader,
  ExecutionSelection,
  type ExecutionWorktreeGitAdapter,
  hasExecutionCommandSourceCandidateTestAuthority,
  makeExecutionWorktreeGitAdapter,
  withExecutionCommandSourceCandidateTestAuthority,
} from "../execution/index.js";
import {
  GithubHostClient,
  githubHostClientLayer,
} from "../github/host/index.js";
import {
  authorizedAcpExecutable,
  makeAcpExecutorRegistration,
} from "../harness/acp/index.js";
import {
  authorizedClaudeExecutable,
  makeClaudeExecutorRegistration,
  makeExecutableVersionReader,
} from "../harness/claude/index.js";
import {
  authorizedCodexExecutable,
  CODEX_WORKER_PROMPT_ARGUMENTS,
  type CodexRuntimeProbeService,
  makeCodexExecutorRegistration,
  makeCodexRuntimeProbeServiceForManager,
} from "../harness/codex/index.js";
import type {
  ExecutorRegistration,
  ExecutorRegistry,
  WorkerApprovals,
} from "../harness/conversation/index.js";
import { InstalledHarnessScanner } from "../harness/installed/index.js";
import {
  authorizedMaiaAgentExecutable,
  authorizedPiExecutable,
  makeMaiaAgentExecutorRegistration,
  makePiExecutorRegistration,
  piExecutorUnavailable,
} from "../harness/pi-executor/index.js";
import {
  makePiManagedRuntimeService,
  type PiManagedRuntimeService,
  resolveManagedPiWorkerArtifact,
} from "../harness/pi-managed/index.js";
import { PI_RPC_SESSION_PACKAGE_VERSION } from "../harness/pi-rpc/contract/index.js";
import {
  makeAuthorizedPiRpcSessionOpener,
  makePiRpcRuntimeService,
} from "../harness/pi-rpc/index.js";
import {
  ACP_ENTRIES,
  makeExecutorRegistry,
} from "../harness/registry/index.js";
import { ownWorkerCli } from "../harness/worker-mcp/index.js";
import {
  type PiRpcIntegration,
  resolvePiRpcExecutable,
} from "../integration-authorization/index.js";
import {
  describeNodeLifecycle,
  type NodeLifecycleEvent,
  nodeLifecycleMachine,
} from "../lifecycle/index.js";
import { pairedClientServices } from "../pairing/index.js";
import {
  makePortLeaseService,
  parsePortLeaseRange,
  type PortLeaseService,
  systemPortProbe,
} from "../port-lease/index.js";
import { RepositoryInspector } from "../project-workspace/repository/index.js";
import {
  defaultProviderPoolUserRoot,
  makeProviderPoolService,
  makeProviderPoolStore,
  type ProviderPoolService,
} from "../provider/index.js";
import { makeReach, type ReachService } from "../reach/index.js";
import {
  executorEnvironmentOf,
  installedReleaseManifest,
  releaseHttpClientLayer,
} from "../release/index.js";
import { acquireRemoteNodes, remotePlatformLayer } from "../remote/index.js";
import type { RemoteNodeJobs } from "../remote/registry/index.js";
import { triggerExecutor } from "../routine/index.js";
import {
  makeRoutinePrecheck,
  type RoutinePrecheckService,
} from "../routine/precheck/index.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors/index.js";
import {
  InstanceLock,
  type InstanceLockResource,
  type LifecycleMetricState,
  LocalConnectionDescriptor,
  LocalCredential,
  type LocalCredentialResource,
  makeNodeObservability,
  ProfilePaths,
  recordRuntimeStartupDuration,
  recordStart,
  recordStartupPhaseDurations,
  recordTransition,
  type ResolvedProfilePaths,
  type StartupPhase,
} from "../runtime/index.js";
import {
  makeBotMcp,
  makeLoopbackPortStore,
  NodeApiServer,
  type NodeApiServerResource,
} from "../runtime/node-api/index.js";
import { makeLocalNodeRequestExecutor } from "../runtime/node-api/request/index.js";
import {
  processResourceLayer,
  ProcessResourceManager,
  withCodexIntegrationAuthorization,
} from "../runtime/process/resource/index.js";
import { readEmbeddedManagedPiWorkerReleaseIdentity } from "../runtime/process/resource/launch/index.js";
import {
  nativeHostPlatformForTarget,
  type NativeProcessHostReleaseIdentity,
} from "../runtime/process/resource/native-host/artifact/index.js";
import {
  keychainStoreFor,
  loginKeychainPath,
  SecretStore,
  secretStoreLayer,
  type SecretStoreService,
  systemdCredsStoreFor,
} from "../secret-store/index.js";
import type { HostCapacity } from "../session/admission/index.js";
import {
  reconcileSessionActivations,
  type SessionActivationServices,
} from "../session/application/index.js";
import {
  guardCoordinatedTarget,
  hostAuthorityFromSettings,
  type HostAuthoritySetting,
} from "../session/host-authority/index.js";
import {
  makeBubblewrapScriptRunner,
  makeSessionWorktreeService,
  readFileInside,
  type SessionWorktreeService,
  type SessionWorktreeSetupRunner,
  setupRunnerOver,
} from "../session/index.js";
import {
  makeSessionRuntimeAdmission,
  readPreviouslyAdmittedSessions,
  type SessionRuntimeAdmission,
} from "../session/runtime/index.js";
import {
  makeSessionStreamHub,
  type SessionStreamHub,
} from "../session/stream/index.js";
import {
  makeSessionCredentials,
  type SessionCredentials,
} from "../session-credential/index.js";
import { CurrentNodeSettings } from "../settings/index.js";
import {
  acquireSkillsSync,
  type SkillsSyncService,
} from "../skills-sync/index.js";
import {
  NodeDatabase,
  type NodeDatabaseResource,
} from "../storage/database/index.js";
import type { TeamWorkspaceBootstrapService } from "../team-workspace/index.js";
import {
  type LiveTerminalRuntimeService,
  makeProfileLiveTerminalRuntime,
} from "../terminal/live/index.js";
import {
  makeVoiceOrchestratorService,
  type VoiceOrchestratorService,
} from "../voice/index.js";

import { startSessionWakes } from "./github-watch.js";
import {
  announceReady,
  type Headrooms,
  makeJournaledHeadrooms,
  untilStopped,
} from "./lifecycle-events.js";
import {
  createConnectionDescriptor,
  createReadyRecord,
  makeNodeRequestExecutorInput,
  makeSessionRequestExecutor,
} from "./node-api.js";
import { configuredStatus, nodeExecutorHost } from "./node-status.js";
import { acquireTeamWorkspaceBootstrap } from "./team-workspace.js";

export type DesktopNodeIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RunDesktopNodeOptions = {
  /**
   * Runs once the Node holds the profile's instance lock and before it
   * serves anything, with the profile it starts. A failure stops the start and
   * releases the lock.
   */
  readonly afterProfileLock?: (
    profile: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Read the first-owner bootstrap confirmation from inherited file descriptor 3. */
  readonly bootstrapChannel?: true;
  readonly definitions?: AgentDefinitionResolver["Service"];
  /** `off` ends approval grants for this run. */
  readonly headlessApprovals?: "off" | "on";
  /** Overrides `node.host_authority` of `config.toml`; `enabled` allows host-authority Sessions. */
  readonly hostAuthority?: HostAuthoritySetting;
  readonly io: DesktopNodeIo;
  readonly nativeProcessHostIdentity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  readonly profile?: string;
  readonly runtimeRootOverride?: string;
  readonly version?: string;
};

/** What a test executor may use from the Node: the approvals a worker raises, the credential a launch gets and, on a started Node, the Session item streams. */
export type ExecutorTestServices = {
  readonly approvals: WorkerApprovals;
  readonly sessionCredential: SessionCredentials["launchEnvironment"];
  readonly streams?: Pick<SessionStreamHub, "openIngest">;
};

/** Vendor executor runtimes built on the Node's own Session admission. */
export type MakeExecutorRuntimes = (
  admission: SessionRuntimeAdmission,
  services: ExecutorTestServices,
) => Effect.Effect<readonly ExecutorRegistration[], never, Scope.Scope>;

/**
 * What a test's Node runs on besides its executors: the host it reads
 * (`capacity`) and, when it names one, the process manager (`processResources`),
 * such as the real process host holding its Terminals, or the secret store
 * (`secrets`), instead of the one the Node's options and profile select.
 */
export type TestNodeHost = {
  readonly capacity: Layer.Layer<HostCapacity>;
  readonly processResources?: Layer.Layer<
    ProcessResourceManager,
    NodeRuntimeError
  >;
  /** Admits Project commands, setup scripts and routine prechecks among them, as a source-candidate Node does. */
  readonly projectCommands?: true;
  readonly secrets?: SecretStoreService;
};

/**
 * Module-private key of the test executor runtimes: no caller can forge it,
 * so options passed to `runDesktopNode` never reach the test path.
 */
const testExecutorRuntimes = Symbol("maia.node.test-executor-runtimes");
const testHostCapacity = Symbol("maia.node.test-host-capacity");
const testProcessResources = Symbol("maia.node.test-process-resources");
const testSecrets = Symbol("maia.node.test-secrets");

type InternalRunDesktopNodeOptions = RunDesktopNodeOptions & {
  readonly executionCommandSourceCandidateTestAuthority?: unknown;
  readonly installedHarnessStartup: {
    readonly pathValue: string;
    readonly platform: NodeJS.Platform;
  };
  /** `runDesktopNodeWithExecutors` sets it; the executable never reaches that entry. */
  readonly [testExecutorRuntimes]?: MakeExecutorRuntimes;
  readonly [testHostCapacity]?: Layer.Layer<HostCapacity>;
  readonly [testProcessResources]?: Layer.Layer<
    ProcessResourceManager,
    NodeRuntimeError
  >;
  readonly [testSecrets]?: SecretStoreService;
};

type LifecycleActor = ActorRefFrom<typeof nodeLifecycleMachine>;

type RuntimeContext = {
  readonly actor: LifecycleActor;
  readonly instanceId: string;
  readonly requestForce: Effect.Effect<void>;
  readonly requestStop: Effect.Effect<void>;
  readonly stopped: Deferred.Deferred<true>;
};

type RuntimeInput = {
  readonly context: RuntimeContext;
  /** The Node's environment, its home's `bin/` first on PATH. */
  readonly executorEnvironment: Readonly<NodeJS.ProcessEnv>;
  readonly lockReleaseGate: ProfileLockReleaseGate;
  readonly options: InternalRunDesktopNodeOptions;
  readonly paths: ResolvedProfilePaths;
  readonly runtimeStartedAtNanos: bigint;
  readonly startedAt: string;
  readonly startupTimings: Map<StartupPhase, number>;
};

type ResolvedRuntimeInput = Omit<RuntimeInput, "context" | "lockReleaseGate">;

type ProfileLockReleaseGate = {
  safe: boolean;
};

type LocalRuntimeResources = {
  readonly availability: UpdateAvailability;
  readonly codex: CodexRuntimeProbeService;
  readonly database: NodeDatabaseResource;
  readonly discovery?: Omit<DiscoveryServices, "database">;
  readonly execution: ExecutionSelection["Service"];
  readonly executors: ExecutorRegistry;
  readonly harnessInstaller: HarnessInstallerService;
  readonly headrooms: Headrooms;
  readonly inspector: RepositoryInspector["Service"];
  readonly installedHarnesses: InstalledHarnessScanner["Service"];
  readonly manager: ProcessResourceManager["Service"];
  readonly monitor: AdminMonitorService;
  readonly nodeApi: NodeApiServerResource;
  readonly pi: PiManagedRuntimeService;
  readonly portLeases: PortLeaseService;
  readonly providerPools: ProviderPoolService;
  readonly reach: ReachService;
  readonly remoteNodes: RemoteNodeJobs;
  readonly routinePrecheck?: RoutinePrecheckService;
  readonly secret: LocalCredentialResource;
  readonly secrets: SecretStoreService;
  readonly sessionCredentials: SessionCredentials;
  readonly sessionStreams: SessionStreamHub;
  readonly sessionWorktrees: SessionWorktreeService;
  readonly skillsList: SkillsListService;
  readonly skillsSync: SkillsSyncService;
  readonly teamWorkspace: TeamWorkspaceBootstrapService;
  readonly terminal: LiveTerminalRuntimeService;
  readonly vendorCli: VendorCliService;
  readonly voiceOrchestrator: VoiceOrchestratorService;
};
type LocalRuntimePrerequisites = Omit<LocalRuntimeResources, "nodeApi"> & {
  readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  readonly nodeApiServer: NodeApiServer["Service"];
};

type NodeApiRuntimeInput = RuntimeInput & {
  readonly nodeApi: NodeApiServerResource;
};

/** The Pi runtime, named by property so no resource key spells a harness id. */
type PiResource = { readonly pi: PiManagedRuntimeService };

type MonitorResourceInput = PiResource &
  Pick<
    LocalRuntimeResources,
    "database" | "execution" | "inspector" | "manager"
  >;

type NodeRuntimeServices =
  | InstalledHarnessScanner
  | InstanceLock
  | LocalConnectionDescriptor
  | LocalCredential
  | NodeApiServer
  | NodeDatabase
  | ProcessResourceManager
  | RepositoryInspector
  | Scope.Scope;

const writeEmergencyDiagnostic = Effect.fn(
  "DesktopNode.writeEmergencyDiagnostic",
)(function* (io: DesktopNodeIo, message: string) {
  const timestamp = DateTime.formatIso(yield* DateTime.now);
  yield* Effect.sync(() => {
    io.stderr(
      `${JSON.stringify({
        component: "node",
        level: "ERROR",
        message,
        recordType: "internal-error",
        schemaVersion: "maia.observability/v1alpha1",
        timestamp,
      })}\n`,
    );
  }).pipe(Effect.ignoreCause);
});

const runtimeLayer = (
  processResources: Layer.Layer<ProcessResourceManager, NodeRuntimeError>,
  installedHarnessStartup: InternalRunDesktopNodeOptions["installedHarnessStartup"],
) =>
  Layer.mergeAll(
    InstalledHarnessScanner.layerFromStartupPath(
      installedHarnessStartup.pathValue,
      installedHarnessStartup.platform,
    ),
    ProfilePaths.layer,
    InstanceLock.layer,
    LocalConnectionDescriptor.layer,
    LocalCredential.layer,
    NodeApiServer.layer,
    NodeDatabase.layer,
    RepositoryInspector.layer,
  ).pipe(Layer.provideMerge(processResources));

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const elapsedMilliseconds = (startedAt: bigint, endedAt: bigint): number =>
  Number(endedAt - startedAt) / 1_000_000;

const measureStartupPhase = Effect.fnUntraced(function* <
  TValue,
  TError,
  TRequirements,
>(
  timings: Map<StartupPhase, number>,
  phase: StartupPhase,
  effect: Effect.Effect<TValue, TError, TRequirements>,
): Effect.fn.Return<TValue, TError, TRequirements> {
  const [duration, result] = yield* Effect.timed(effect);
  timings.set(phase, Duration.toMillis(duration));
  return result;
});

const recordStartupDuration = (input: RuntimeInput, readyAt: bigint) =>
  recordRuntimeStartupDuration(
    elapsedMilliseconds(input.runtimeStartedAtNanos, readyAt),
  );

const createTestBarrier = (barrierPath: string) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      catch: (error) =>
        asNodeRuntimeError(
          error,
          "internal_error",
          "Could not create the startup test barrier.",
        ),
      try: () =>
        writeFile(barrierPath, "acquired\n", {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        }),
    }),
    () =>
      Effect.promise(() =>
        unlink(barrierPath).catch((error: unknown) => {
          if (!isMissing(error)) throw error;
        }),
      ).pipe(Effect.ignoreCause),
  );

const waitAtTestStartupBarrier = Effect.fn(
  "DesktopNode.waitAtTestStartupBarrier",
)(function* (paths: ResolvedProfilePaths) {
  if (
    process.env.MAIA_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_STARTUP_BARRIER !== "1"
  ) {
    return;
  }
  const barrierPath = join(paths.runtimeDirectory, "startup.barrier");
  yield* createTestBarrier(barrierPath);
  yield* Effect.never;
});

const waitAtTestDatabaseAcquisitionBarrier = Effect.fn(
  "DesktopNode.waitAtTestDatabaseAcquisitionBarrier",
)(function* (paths: ResolvedProfilePaths) {
  if (
    process.env.MAIA_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_DATABASE_ACQUISITION_BARRIER !== "1"
  ) {
    return;
  }
  yield* createTestBarrier(
    join(paths.runtimeDirectory, "database-acquisition.barrier"),
  );
  yield* Effect.never;
});

const waitAtTestReconciliationAdmissionBarrier = Effect.fn(
  "DesktopNode.waitAtTestReconciliationAdmissionBarrier",
)(function* (paths: ResolvedProfilePaths) {
  if (
    process.env.MAIA_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_RECONCILE_BARRIER !== "1"
  ) {
    return;
  }
  yield* createTestBarrier(
    join(paths.runtimeDirectory, "reconciliation-admission.barrier"),
  );
  yield* Effect.never;
});

const failClosedTestReconciliationIfRequested = Effect.fn(
  "DesktopNode.failClosedTestReconciliation",
)(function* () {
  if (
    process.env.MAIA_TEST_MODE !== "1" ||
    process.env.MAIA_NODE_TEST_RECONCILE_FAILURE !== "1"
  ) {
    return;
  }
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "internal_error",
      "Session activation reconciliation failed.",
    ),
  );
});

const transition = (
  actor: LifecycleActor,
  event: NodeLifecycleEvent,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const describeMetricState = (): LifecycleMetricState =>
      actor.getSnapshot().matches({ draining: "forced" })
        ? "draining.forced"
        : describeNodeLifecycle(actor.getSnapshot().value);
    const from = describeMetricState();
    actor.send(event);
    const to = describeMetricState();
    if (from !== to) yield* recordTransition(from, to);
  });

const acquireRuntimeContext = Effect.acquireRelease(
  Effect.gen(function* () {
    const actor = createActor(nodeLifecycleMachine).start();
    const stopped = yield* Deferred.make<true>();
    actor.send({ type: "start" });
    const requestStop = Deferred.succeed(stopped, true).pipe(
      Effect.flatMap((accepted) =>
        accepted ? transition(actor, { type: "stop" }) : Effect.void,
      ),
    );
    const requestForce = transition(actor, { type: "force" });

    return {
      actor,
      instanceId: `instance_${randomUUID().replaceAll("-", "")}`,
      requestForce,
      requestStop,
      stopped,
    } satisfies RuntimeContext;
  }),
  (context, exit) =>
    Effect.sync(() => {
      context.actor.send({ type: Exit.isFailure(exit) ? "fail" : "stopped" });
      context.actor.stop();
    }),
);

const writeReadiness = (input: NodeApiRuntimeInput) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "Could not write the Maia node readiness record.",
      ),
    try: () => {
      const output = `${JSON.stringify(createReadyRecord(input))}\n`;
      if (
        Buffer.byteLength(output) > MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES
      ) {
        throw makeNodeRuntimeError(
          "internal_error",
          "The Maia node readiness record exceeds its size limit.",
        );
      }
      input.options.io.stdout(output);
    },
  });

const releaseDatabase = Effect.fn("DesktopNode.releaseDatabase")(function* (
  resource: NodeDatabaseResource,
  gate: ProfileLockReleaseGate,
) {
  yield* resource.release.pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        gate.safe = false;
        yield* Effect.logError(
          "maia.node.database_cleanup_failed",
          new Map<string, unknown>([["code", error.code]]),
        );
      }),
    ),
  );
});

const acquireDatabase = Effect.fn("DesktopNode.acquireDatabase")(function* (
  input: RuntimeInput,
) {
  yield* waitAtTestDatabaseAcquisitionBarrier(input.paths);
  const databaseService = yield* NodeDatabase;
  return yield* Effect.acquireRelease(
    measureStartupPhase(
      input.startupTimings,
      "database",
      databaseService.acquire(input.paths, {
        stopping: Deferred.isDone(input.context.stopped),
      }),
    ),
    (resource) => releaseDatabase(resource, input.lockReleaseGate),
  );
});

const acquireCredential = Effect.fn("DesktopNode.acquireCredential")(function* (
  input: RuntimeInput,
) {
  const credential = yield* LocalCredential;
  return yield* Effect.acquireRelease(
    measureStartupPhase(
      input.startupTimings,
      "local_credential",
      credential.acquire(input.paths),
    ),
    (resource) => resource.release,
  );
});

const acquireRuntimeServices = Effect.fn("DesktopNode.acquireRuntimeServices")(
  function* () {
    const nodeApiServer = yield* NodeApiServer;
    const inspector = yield* RepositoryInspector;
    const manager = yield* ProcessResourceManager;
    const installedHarnesses = yield* InstalledHarnessScanner;
    return {
      inspector,
      installedHarnesses,
      manager,
      nodeApiServer,
    };
  },
);

/** What a coordinator's requests reach: the host-authority guard for a driven Session and, under a Project's grant, its approval answers. */
const coordinatorServices = (
  database: Parameters<typeof coordinatorAnswers>[0] &
    Parameters<typeof guardCoordinatedTarget>[0],
  options: Parameters<typeof coordinatorAnswers>[1],
) => ({
  guardCoordinatedSession: guardCoordinatedTarget(database),
  ...coordinatorAnswers(database, options),
});

/** What a remote caller reaches: a paired client's pairing proof and a bot's MCP endpoint, both over the Node's own operator executor. */
const accessServices = Effect.fn("DesktopNode.accessServices")(function* (
  input: RuntimeInput,
  resources: LocalRuntimePrerequisites,
  executeRequest: ReturnType<typeof makeLocalNodeRequestExecutor>,
) {
  const { database, secret } = resources;
  const delegate: Parameters<typeof pairedClientServices>[1] = (request) =>
    executeRequest(request, secret.token);
  return {
    mcp: yield* makeBotMcp({
      delegate,
      propose: database.inbox.propose,
      resolve: database.resolveBotToken,
      version: input.options.version ?? "0.0.0",
    }),
    ...(yield* pairedClientServices(database, delegate)),
  };
});

const makeNodeApiServerInput = Effect.fn("DesktopNode.nodeApiServerInput")(
  function* (input: RuntimeInput, resources: LocalRuntimePrerequisites) {
    const scope = { ...resources, input };
    const executeRequest = makeLocalNodeRequestExecutor(
      makeNodeRequestExecutorInput(scope),
    );
    const cursorSigningKey = yield* Effect.acquireRelease(
      Effect.sync(() => randomBytes(32)),
      (key) => Effect.sync(() => key.fill(0)),
    );
    return {
      attach: {
        hub: resources.sessionStreams,
        sessionExists: resources.database.sessionStreamSessionExists,
      },
      cursorSigningKey,
      database: resources.database,
      executeRequest,
      executeSessionRequest: makeSessionRequestExecutor(scope),
      executeTriggerCall: triggerExecutor(resources),
      instanceId: input.context.instanceId,
      localCredential: resources.secret.token,
      ...(yield* accessServices(input, resources, executeRequest)),
      requestForce: input.context.requestForce,
      requestStop: input.context.requestStop,
      ...coordinatorServices(resources.database, input.options),
    };
  },
);

/** The Node's bounded background schedules: event retention and goal drift. */
const startSweeps = (database: NodeDatabaseResource) =>
  Effect.andThen(startEventPruner(database), startDriftSweep(database));

const listenNodeApi = Effect.fn("DesktopNode.listenNodeApi")(function* (
  input: RuntimeInput,
  resources: LocalRuntimePrerequisites,
) {
  const serverInput = yield* makeNodeApiServerInput(input, resources);
  const nodeApi = yield* resources.nodeApiServer.acquire({
    ...serverInput,
    loopbackPort: yield* makeLoopbackPortStore(input.paths.stateDirectory).pipe(
      Effect.provide(NodeFileSystem.layer),
    ),
  });
  // The stored reach setting (D-230) opens the private-network listener; a failure leaves loopback serving.
  yield* resources.reach.start((bind) =>
    resources.nodeApiServer.acquireReach(serverInput, bind),
  );
  // Launches wait for the origin, so no worker starts before the API listens.
  yield* resources.sessionCredentials.publishOrigin(nodeApi.origin);
  return { ...resources, nodeApi } satisfies LocalRuntimeResources & {
    readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  };
});

type LocalResourceRequirements =
  | InstalledHarnessScanner
  | LocalCredential
  | NodeApiServer
  | NodeDatabase
  | ProcessResourceManager
  | RepositoryInspector
  | Scope.Scope;

const vendorIntegrationsSupported = (input: RuntimeInput): boolean => {
  const identity = input.options.nativeProcessHostIdentity;
  return (
    identity !== undefined &&
    nativeHostPlatformForTarget(identity.targetTriple, {
      architecture: process.arch,
      platform: process.platform,
    })?.vendorIntegrations === true
  );
};

const codexAuthorizationEnabled = (input: RuntimeInput): boolean =>
  (input.options.runtimeRootOverride === undefined &&
    vendorIntegrationsSupported(input)) ||
  (process.env.MAIA_TEST_MODE === "1" &&
    process.env.MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION === "1");

const acquireAuthorizedProcessResources = Effect.fn(
  "DesktopNode.acquireAuthorizedProcessResources",
)(function* (
  input: RuntimeInput,
  baseManager: ProcessResourceManager["Service"],
): Effect.fn.Return<
  {
    readonly codex: CodexRuntimeProbeService;
    readonly manager: ProcessResourceManager["Service"];
  },
  NodeRuntimeError,
  Scope.Scope
> {
  const manager = yield* withCodexIntegrationAuthorization({
    databasePath: input.paths.databasePath,
    enabled: codexAuthorizationEnabled(input),
    manager: baseManager,
  });
  return {
    codex: makeCodexRuntimeProbeServiceForManager(manager),
    manager,
  };
});

const acquireStorageAndCredential = Effect.fn(
  "DesktopNode.acquireStorageAndCredential",
)(function* (input: RuntimeInput): Effect.fn.Return<
  {
    readonly database: NodeDatabaseResource;
    readonly secret: LocalCredentialResource;
  },
  NodeRuntimeError,
  LocalResourceRequirements
> {
  const [database, secret] = yield* Effect.all(
    [acquireDatabase(input), acquireCredential(input)],
    { concurrency: 2 },
  );
  return { database, secret };
});

const acquireExecutionSelection = Effect.fn(
  "DesktopNode.acquireExecutionSelection",
)(function* (
  database: NodeDatabaseResource,
  inspector: RepositoryInspector["Service"],
) {
  return yield* ExecutionSelection.pipe(
    Effect.provide(ExecutionSelection.layerFromDatabase(database, inspector)),
  );
});

const makeMonitorReads = (
  input: RuntimeInput,
  resources: MonitorResourceInput,
) =>
  makeAdminMonitorApplicationReads({
    ...resources,
    runtime: {
      maiaVersion: input.options.version ?? "0.0.0",
      runtimeDirectory: input.paths.runtimeDirectory,
    },
    status: configuredStatus(input, resources.database, resources.manager)(),
  });

const acquireMonitor = Effect.fn("DesktopNode.acquireMonitor")(
  (input: RuntimeInput, resources: MonitorResourceInput) =>
    makeAdminMonitorService({
      instanceId: input.context.instanceId,
      readSnapshot: makeAdminMonitorSnapshotReader(
        makeMonitorReads(input, resources),
      ),
    }),
);

/** Advisory port leases; an invalid range disables leasing, never the Node. */
const acquirePortLeases = Effect.fn("DesktopNode.acquirePortLeases")(function* (
  input: RuntimeInput,
  database: NodeDatabaseResource,
) {
  const range = parsePortLeaseRange((yield* CurrentNodeSettings).portRange);
  if (range === undefined)
    yield* Effect.logWarning("maia.node.port_lease_range_invalid");
  return yield* makePortLeaseService({
    probe: systemPortProbe,
    ...(range === undefined ? {} : { range }),
    store: database.makePortLeaseStore(input.context.instanceId),
  });
});

/**
 * What a Session runtime holds and gives back when its scope closes: port
 * leases end with an ended Session; its credential, minted in the launch
 * scope, ends with that scope and resolves while the Session holds a
 * runtime slot and at no other time.
 */
const acquireSessionEndings = Effect.fn("DesktopNode.acquireSessionEndings")(
  function* (input: RuntimeInput, database: NodeDatabaseResource) {
    const headrooms = yield* makeJournaledHeadrooms(
      input.paths.stateDirectory,
      input.options[testHostCapacity] ?? "live",
      database,
    );
    const portLeases = yield* acquirePortLeases(input, database);
    const previouslyAdmittedSessions =
      yield* readPreviouslyAdmittedSessions(database);
    const sessionAdmission = yield* makeSessionRuntimeAdmission({
      afterRelease: portLeases.releaseEndedSession,
      maximumActiveSessions: (database.admissionCaps ?? defaultAdmissionCaps)
        .maximumActiveSessions,
      previouslyAdmittedSessions,
      stopping: Deferred.isDone(input.context.stopped),
    });
    // A launch scope revokes its own credential before admission frees its slot.
    const sessionCredentials = yield* makeSessionCredentials(database, {
      activeSessions: sessionAdmission.activeSessions,
    });
    yield* Effect.forkScoped(
      portLeases.runReconciliation(sessionAdmission.activeSessions),
    );
    return { headrooms, portLeases, sessionAdmission, sessionCredentials };
  },
);

/**
 * The Session item streams; this Node instance is their epoch. They read the
 * HTML pages a Session writes through the worktree's contained file read.
 */
const acquireSessionStreams = (
  input: RuntimeInput,
  storage: { readonly database: NodeDatabaseResource },
) =>
  makeSessionStreamHub({
    epoch: input.context.instanceId,
    readFile: readFileInside,
    store: storage.database,
  });

/**
 * The profile's secret store as the `SecretStore` service: owner-private
 * files until the profile chose the platform's managed store, the Keychain on
 * macOS or systemd-creds on Linux, which runs through this Node's process
 * manager. The Node supplies the file system and random source here, once,
 * under the profile lock.
 */
const selectSecrets = Effect.fn("DesktopNode.selectSecrets")(
  function* (input: RuntimeInput, manager: ProcessResourceManager["Service"]) {
    const accountsDirectory = connectionAccountsDirectory(
      input.paths.stateDirectory,
    );
    const local = yield* makeGatewayFileSecretStore(accountsDirectory);
    return yield* SecretStore.pipe(
      Effect.provide(
        secretStoreLayer({
          accountsDirectory,
          keychainPath: loginKeychainPath(),
          local,
          managed: {
            keychain: keychainStoreFor(manager),
            systemdCreds: systemdCredsStoreFor(manager),
          },
          platform: process.platform,
          stateDirectory: input.paths.stateDirectory,
        }),
      ),
    );
  },
  Effect.provide([NodeFileSystem.layer, NodeCrypto.layer]),
);

const acquireLocalPrerequisites = Effect.fn("DesktopNode.acquirePrerequisites")(
  function* (input: RuntimeInput) {
    const { manager: baseManager, ...runtime } =
      yield* acquireRuntimeServices();
    const storage = yield* acquireStorageAndCredential(input);
    const execution = yield* acquireExecutionSelection(
      storage.database,
      runtime.inspector,
    );
    const sessionStreams = yield* acquireSessionStreams(input, storage);
    const endings = yield* acquireSessionEndings(input, storage.database);
    const processResources = yield* acquireAuthorizedProcessResources(
      input,
      baseManager,
    );
    const secrets =
      input.options[testSecrets] ??
      (yield* selectSecrets(input, processResources.manager));
    return {
      ...endings,
      execution,
      processResources,
      runtime,
      secrets,
      sessionStreams,
      storage,
    };
  },
);

type LocalPrerequisites = Effect.Success<
  ReturnType<typeof acquireLocalPrerequisites>
>;

const acquireExecutionCommand = Effect.fn(
  "DesktopNode.acquireExecutionCommand",
)(function* (input: RuntimeInput, base: LocalPrerequisites) {
  if (
    !hasExecutionCommandSourceCandidateTestAuthority(
      input.options.executionCommandSourceCandidateTestAuthority,
    )
  ) {
    return;
  }
  return yield* ExecutionCommandRunner.pipe(
    Effect.provide(
      ExecutionCommandRunner.layer({
        database: base.storage.database,
        inspector: base.runtime.inspector,
        manager: base.processResources.manager,
      }),
    ),
  );
});

const acquireExecutionFileReader = Effect.fn(
  "DesktopNode.acquireExecutionFileReader",
)(function* (input: RuntimeInput, base: LocalPrerequisites) {
  if (
    !hasExecutionCommandSourceCandidateTestAuthority(
      input.options.executionCommandSourceCandidateTestAuthority,
    )
  ) {
    return;
  }
  return yield* ExecutionFileReader.pipe(
    Effect.provide(
      ExecutionFileReader.layer({
        database: base.storage.database,
        inspector: base.runtime.inspector,
      }),
    ),
  );
});

const acquireExecutionCandidates = Effect.fn(
  "DesktopNode.acquireExecutionCandidates",
)(function* (input: RuntimeInput, base: LocalPrerequisites) {
  const executionCommand = yield* acquireExecutionCommand(input, base);
  const executionFileReader = yield* acquireExecutionFileReader(input, base);
  const executionWorktree = makeExecutionWorktreeGitAdapter({
    database: base.storage.database,
    inspector: base.runtime.inspector,
    manager: base.processResources.manager,
  });
  const scripts =
    executionCommand === undefined
      ? undefined
      : yield* acquireContainedScripts(input, base);
  const sessionWorktrees = yield* acquireSessionWorktrees(input, base, {
    executionWorktree,
    ...(scripts === undefined ? {} : { setup: scripts.setup }),
  });
  return {
    ...(executionCommand === undefined ? {} : { executionCommand }),
    ...(executionFileReader === undefined ? {} : { executionFileReader }),
    executionWorktree,
    ...(scripts === undefined
      ? {}
      : { routinePrecheck: scripts.routinePrecheck }),
    sessionWorktrees,
  };
});

/**
 * The Node's one contained script runner, where it admits Project commands at
 * all: Project setup and routine prechecks both run in it, inside bubblewrap.
 */
const acquireContainedScripts = Effect.fn(
  "DesktopNode.acquireContainedScripts",
)(function* (input: RuntimeInput, base: LocalPrerequisites) {
  const fileSystem = yield* FileSystem.FileSystem.pipe(
    Effect.provide(NodeFileSystem.layer),
  );
  const run = makeBubblewrapScriptRunner({
    environment: executorBase(input, base).environment,
    fileSystem,
    manager: base.processResources.manager,
    nodePaths: input.paths,
  });
  return {
    routinePrecheck: makeRoutinePrecheck({
      fileSystem,
      run,
      scratchRoot: input.paths.stateDirectory,
      workspace: base.storage.database.readPrecheckWorkspace,
    }),
    setup: setupRunnerOver(run),
  };
});

/** Coding Session worktrees and their pruning sweep. */
const acquireSessionWorktrees = Effect.fn(
  "DesktopNode.acquireSessionWorktrees",
)(function* (
  input: RuntimeInput,
  base: LocalPrerequisites,
  options: {
    readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
    readonly setup?: SessionWorktreeSetupRunner;
  },
) {
  const fileSystem = yield* FileSystem.FileSystem.pipe(
    Effect.provide(NodeFileSystem.layer),
  );
  const service = makeSessionWorktreeService({
    database: base.storage.database,
    fileSystem,
    inspector: base.runtime.inspector,
    manager: base.processResources.manager,
    nodePrivateRoot: input.paths.stateDirectory,
    ...(options.setup === undefined ? {} : { setup: options.setup }),
    worktrees: options.executionWorktree,
  });
  yield* Effect.forkScoped(service.runPruning);
  return service;
});

const acquireProviderPools = Effect.fn("DesktopNode.acquireProviderPools")(
  function* (base: LocalPrerequisites) {
    const store = makeProviderPoolStore();
    const leases =
      base.storage.database.makeProviderCredentialLeaseAuthority(store);
    yield* leases.reconcile;
    return {
      leases,
      service: makeProviderPoolService(store, leases),
    };
  },
);

const acquireManagedPiExtensions = Effect.fn(
  "DesktopNode.acquireManagedPiExtensions",
)(function* (base: LocalPrerequisites) {
  const providerPools = yield* acquireProviderPools(base);
  const managedPiRelease = readEmbeddedManagedPiWorkerReleaseIdentity();
  const artifact = yield* managedPiRelease === undefined
    ? resolveManagedPiWorkerArtifact()
    : resolveManagedPiWorkerArtifact(managedPiRelease);
  const pi = yield* makePiManagedRuntimeService(
    {
      artifact,
      database: base.storage.database,
      manager: base.processResources.manager,
      providerLeases: providerPools.leases,
    },
    { admission: base.sessionAdmission },
  );
  return { pi, providerPools };
});

const acquirePiRpcSessionExtensions = Effect.fn(
  "DesktopNode.acquirePiRpcSessionExtensions",
)(function* (base: LocalPrerequisites) {
  const providerPools = yield* acquireProviderPools(base);
  const pi = yield* makePiRpcRuntimeService(
    {
      executableVersion: PI_RPC_SESSION_PACKAGE_VERSION,
      openConversation: makeAuthorizedPiRpcSessionOpener({
        manager: base.processResources.manager,
        providerLeases: providerPools.leases,
      }),
    },
    { admission: base.sessionAdmission },
  );
  return { pi, providerPools };
});

const acquirePiExtensions = Effect.fn("DesktopNode.acquirePiExtensions")(
  function* (base: LocalPrerequisites) {
    return process.platform === "darwin"
      ? yield* acquirePiRpcSessionExtensions(base)
      : yield* acquireManagedPiExtensions(base);
  },
);

/** Vendor executor registry; each vendor adapter is one entry. */
/**
 * What no worker tree reads on Linux: the profile runtime directory (its
 * connection descriptor and the operator's bearer) and the Maia auth file.
 */
const workerReadDenials = (
  input: RuntimeInput,
  environment: NodeJS.ProcessEnv,
): readonly string[] => [
  input.paths.runtimeDirectory,
  join(defaultProviderPoolUserRoot(environment), "auth.json"),
];

const executorBase = (input: RuntimeInput, base: LocalPrerequisites) => {
  const environment = input.executorEnvironment;
  return {
    approvals: base.storage.database.approvals,
    environment,
    executorHost: nodeExecutorHost,
    leasedPorts: base.portLeases.leasedPorts,
    maiaVersion: input.options.version ?? "0.0.0",
    manager: base.processResources.manager,
    readConnection: base.storage.database.readConnection,
    readDenials: workerReadDenials(input, environment),
    recordLimit: base.storage.database.recordConnectionLimit,
    recordUsage: base.storage.database.recordConnectionUsage,
    secrets: base.secrets,
    sessionCredential: base.sessionCredentials.launchEnvironment,
    workerCli: ownWorkerCli(process.execPath),
  };
};

/** Claude launches the approved binary and reads its version from that file to choose the Bash sandbox's settings. */
const claudeDependencies = Effect.fn("DesktopNode.claudeDependencies")(
  function* (
    input: RuntimeInput,
    base: LocalPrerequisites,
    fileSystem: FileSystem.FileSystem,
  ) {
    return {
      ...executorBase(input, base),
      executableVersion: yield* makeExecutableVersionReader(fileSystem),
      nodePrivateRoot: input.paths.stateDirectory,
      query: (request: Parameters<typeof claudeQuery>[0]) =>
        claudeQuery(request),
      resolveExecutable: authorizedClaudeExecutable(() =>
        base.storage.database.showClaudeCodeIntegrationAuthorization(),
      ),
    };
  },
);

/**
 * A Pi RPC executor's registration with why it cannot run a Session now: its
 * command missing from the Node's PATH, read at each report as the
 * integration plan reads it, or no approved executable.
 */
const withPiAvailability =
  (
    integration: PiRpcIntegration,
    resolveExecutable: () => Effect.Effect<unknown, NodeRuntimeError>,
    environment: NodeJS.ProcessEnv,
  ) =>
  <TRegistration extends object>(registration: TRegistration) => ({
    ...registration,
    unavailable: piExecutorUnavailable(
      () => resolvePiRpcExecutable(integration, environment.PATH ?? ""),
      resolveExecutable,
    ),
  });

/** The Maia agent executor, launching the `maia` a person approved (D-447). */
const acquireMaiaAgentExecutor = (
  input: RuntimeInput,
  base: LocalPrerequisites,
  fileSystem: FileSystem.FileSystem,
) => {
  const resolveExecutable = authorizedMaiaAgentExecutable(() =>
    base.storage.database.showMaiaAgentIntegrationAuthorization(),
  );
  const shared = executorBase(input, base);
  return makeMaiaAgentExecutorRegistration(
    { ...shared, fileSystem, resolveExecutable },
    { admission: base.sessionAdmission, streams: base.sessionStreams },
  ).pipe(
    Effect.map(
      withPiAvailability(
        EXECUTOR_IDS.maiaAgent,
        resolveExecutable,
        shared.environment,
      ),
    ),
  );
};

/**
 * The pi executor, launching the `pi` a person approved with the extension
 * this Node's `@maiaos/agent` ships (D-447).
 */
const acquirePiExecutor = (
  input: RuntimeInput,
  base: LocalPrerequisites,
  fileSystem: FileSystem.FileSystem,
) => {
  const resolveExecutable = authorizedPiExecutable(EXECUTOR_IDS.pi, () =>
    base.storage.database.showPiIntegrationAuthorization(),
  );
  const shared = executorBase(input, base);
  return makePiExecutorRegistration(
    { ...shared, fileSystem, resolveExecutable },
    { admission: base.sessionAdmission, streams: base.sessionStreams },
  ).pipe(
    Effect.map(
      withPiAvailability(
        EXECUTOR_IDS.pi,
        resolveExecutable,
        shared.environment,
      ),
    ),
  );
};

/**
 * One registration per ACP entry (H4), each launching the binary a person
 * approved for the entry's id and no other.
 */
const acquireAcpExecutors = (
  input: RuntimeInput,
  base: LocalPrerequisites,
  fileSystem: FileSystem.FileSystem,
) =>
  Effect.forEach(ACP_ENTRIES, (entry) =>
    makeAcpExecutorRegistration(
      entry,
      {
        ...executorBase(input, base),
        fileSystem,
        resolveExecutable: authorizedAcpExecutable(entry, () =>
          base.storage.database.acpIntegrationOperations(entry.id).show(),
        ),
      },
      { admission: base.sessionAdmission, streams: base.sessionStreams },
    ),
  );

/**
 * One registration per vendor, each launching the binary a person approved
 * with `maia integration apply <vendor>` and no other.
 */
const acquireVendorExecutors = Effect.fn("DesktopNode.acquireVendorExecutors")(
  function* (input: RuntimeInput, base: LocalPrerequisites) {
    const database = base.storage.database;
    const options = {
      admission: base.sessionAdmission,
      streams: base.sessionStreams,
    };
    const fileSystem = yield* FileSystem.FileSystem.pipe(
      Effect.provide(NodeFileSystem.layer),
    );
    const codex = yield* makeCodexExecutorRegistration(
      {
        ...executorBase(input, base),
        fileSystem,
        resolveExecutable: authorizedCodexExecutable(() =>
          database.showCodexIntegrationAuthorization(),
        ),
      },
      options,
    );
    const claude = yield* makeClaudeExecutorRegistration(
      yield* claudeDependencies(input, base, fileSystem),
      options,
    );
    const maiaAgent = yield* acquireMaiaAgentExecutor(input, base, fileSystem);
    const pi = yield* acquirePiExecutor(input, base, fileSystem);
    const acp = yield* acquireAcpExecutors(input, base, fileSystem);
    return [claude, codex, maiaAgent, pi, ...acp];
  },
);

const acquireExecutors = (input: RuntimeInput, base: LocalPrerequisites) =>
  (input.options[testExecutorRuntimes] === undefined
    ? acquireVendorExecutors(input, base)
    : input.options[testExecutorRuntimes](base.sessionAdmission, {
        approvals: base.storage.database.approvals,
        sessionCredential: base.sessionCredentials.launchEnvironment,
        streams: base.sessionStreams,
      })
  ).pipe(Effect.flatMap(makeExecutorRegistry));

/** Account probes and sign-ins run the same approved `codex` as Codex workers. */
const acquireConnectionUsage = Effect.fn("DesktopNode.acquireConnectionUsage")(
  function* (input: RuntimeInput, base: LocalPrerequisites) {
    const database = base.storage.database;
    const shared = executorBase(input, base);
    return makeConnectionUsageService({
      codex: {
        environment: shared.environment,
        maiaVersion: shared.maiaVersion,
        manager: shared.manager,
        resolveExecutable: authorizedCodexExecutable(() =>
          database.showCodexIntegrationAuthorization(),
        ),
      },
      nodePrivateRoot: input.paths.stateDirectory,
      recordUsage: database.recordConnectionUsage,
      scope: yield* Effect.scope,
    });
  },
);

const acquireVoiceOrchestrator = (
  input: RuntimeInput,
  base: LocalPrerequisites,
  pi: PiManagedRuntimeService,
) =>
  makeVoiceOrchestratorService({
    database: base.storage.database,
    pi,
    status: configuredStatus(
      input,
      base.storage.database,
      base.processResources.manager,
    )(),
  });

/** Codex discovery runs the approved `codex app-server`, like Codex workers. */
const discoveryCodex = (
  input: RuntimeInput,
  base: LocalPrerequisites,
  fileSystem: FileSystem.FileSystem,
) => {
  const shared = executorBase(input, base);
  const database = base.storage.database;
  return makeCodexThreadStore({
    environment: shared.environment,
    fileSystem,
    maiaVersion: shared.maiaVersion,
    manager: shared.manager,
    resolveExecutable: authorizedCodexExecutable(() =>
      database.showCodexIntegrationAuthorization(),
    ),
    temporaryDirectory: join(
      input.paths.stateDirectory,
      "harness",
      "discovery",
      "tmp",
    ),
  });
};

/**
 * Native session stores in the operator's own account roots: Claude Code
 * through the Agent SDK and Codex through `codex app-server`. Maia reads them
 * when an operator asks.
 */
const acquireDiscovery = Effect.fn("DesktopNode.acquireDiscovery")(function* (
  input: RuntimeInput,
  base: LocalPrerequisites,
) {
  const { environment } = executorBase(input, base);
  const fileSystem = yield* FileSystem.FileSystem.pipe(
    Effect.provide(NodeFileSystem.layer),
  );
  const claudeRoot = claudeConfigRoot(environment);
  const hostRoot = claudeConfigRoot(
    Object.fromEntries([["HOME", environment.HOME]]),
  );
  return {
    claude: sdkClaudeSessionStore,
    ...(claudeRoot === undefined ? {} : { claudeConfigRoot: claudeRoot }),
    codex: discoveryCodex(input, base, fileSystem),
    fileSystem,
    ...(hostRoot === undefined ? {} : { hostClaudeConfigRoot: hostRoot }),
  } satisfies Omit<DiscoveryServices, "database">;
});
/**
 * Reads the installed Claude Code and Codex CLIs for `connection.detect` and
 * `maia setup`: their own `--version` and status commands, and Codex's prompt
 * render with and without the worker's prompt keys, run with the
 * Node's PATH and a Session's inherited variables, outside the process
 * resource manager like ssh, each bounded by a short timeout.
 */
const acquireVendorCli = (input: RuntimeInput, base: LocalPrerequisites) =>
  makeVendorCliService({
    codexWorkerPromptArguments: CODEX_WORKER_PROMPT_ARGUMENTS,
    environment: executorBase(input, base).environment,
    maiaVersion: input.options.version ?? "0.0.0",
  }).pipe(Effect.provide(remotePlatformLayer));

/**
 * Installs and updates Claude Code and Codex for `harness.install` and
 * `harness.update`: the Node's own npm with the Node's PATH, an empty home
 * of its own and the public registry, outside the process resource manager
 * like the vendor CLI reads, each run bounded by a deadline.
 */
const acquireHarnessInstaller = (
  input: RuntimeInput,
  base: LocalPrerequisites,
) =>
  makeHarnessInstaller(executorBase(input, base).environment).pipe(
    Effect.provide(remotePlatformLayer),
  );

/**
 * Reads pull requests through the host's own signed-in `gh` (D-461), with
 * the Node's PATH and home, outside the process resource manager like the
 * vendor CLI reads, each command bounded by a short deadline. It refuses to
 * read while the Node's owner keeps host authority off.
 */
const acquireGithubHost = (input: RuntimeInput, base: LocalPrerequisites) =>
  Effect.gen(function* () {
    return yield* GithubHostClient;
  }).pipe(
    Effect.provide(
      githubHostClientLayer({
        environment: executorBase(input, base).environment,
        ...(input.options.hostAuthority === undefined
          ? {}
          : { hostAuthority: input.options.hostAuthority }),
      }),
    ),
    Effect.provide(remotePlatformLayer),
  );

/** The bundled `skills` CLI's listing for `agents.detect`: a registered `skills-listing` launch from the real home, under the worker read denials. */
const acquireSkillsList = (input: RuntimeInput, base: LocalPrerequisites) =>
  Effect.gen(function* () {
    const environment = executorBase(input, base).environment;
    return yield* makeSkillsListService({
      environment,
      manager: yield* ProcessResourceManager,
      readDenials: workerReadDenials(input, environment),
    });
  }).pipe(
    Effect.provide(remotePlatformLayer),
    Effect.provide(NodeCrypto.layer),
  );

const acquireVendors = (input: RuntimeInput, base: LocalPrerequisites) =>
  Effect.all({
    availability: makeUpdateAvailability().pipe(
      Effect.provide(releaseHttpClientLayer),
    ),
    connectionUsage: acquireConnectionUsage(input, base),
    discovery: acquireDiscovery(input, base),
    executors: acquireExecutors(input, base),
    gatewayModels: makeGatewayModelsService().pipe(
      Effect.provide(gatewayHttpClientLayer),
    ),
    githubHost: acquireGithubHost(input, base),
    harnessInstaller: acquireHarnessInstaller(input, base),
    remoteNodes: acquireRemoteNodes(
      base.storage.database.remoteNodes,
      installedReleaseManifest({ version: input.options.version ?? "0.0.0" }),
    ),
    skillsList: acquireSkillsList(input, base),
    skillsSync: acquireSkillsSync(
      base.storage.database,
      input.paths.stateDirectory,
    ).pipe(Effect.provide(remotePlatformLayer)),
    vendorCli: acquireVendorCli(input, base),
  });

const acquireLocalExtensions = Effect.fn("DesktopNode.acquireExtensions")(
  function* (input: RuntimeInput, base: LocalPrerequisites) {
    const { pi, providerPools } = yield* acquirePiExtensions(base);
    const vendors = yield* acquireVendors(input, base);
    const terminal = yield* makeProfileLiveTerminalRuntime(input.paths, base);
    const executionCandidates = yield* acquireExecutionCandidates(input, base);
    const monitor = yield* acquireMonitor(input, {
      database: base.storage.database,
      execution: base.execution,
      inspector: base.runtime.inspector,
      manager: base.processResources.manager,
      pi,
    });
    const voiceOrchestrator = yield* acquireVoiceOrchestrator(input, base, pi);
    const teamWorkspace = yield* acquireTeamWorkspaceBootstrap({
      bootstrapChannel: input.options.bootstrapChannel === true,
      epoch: input.context.instanceId,
      paths: input.paths,
      store: base.storage.database.teamWorkspace,
      token: base.storage.secret.token,
    });
    return Object.assign(executionCandidates, {
      ...vendors,
      monitor,
      pi,
      providerPools: providerPools.service,
      teamWorkspace,
      terminal,
      voiceOrchestrator,
    });
  },
);

const acquireLocalResources = Effect.fn("DesktopNode.acquireResources")(
  function* (input: RuntimeInput) {
    const base = yield* acquireLocalPrerequisites(input);
    const extensions = yield* acquireLocalExtensions(input, base);
    const reach = yield* makeReach(base.storage.database);
    return {
      ...base.processResources,
      ...base.runtime,
      ...base.storage,
      ...extensions,
      execution: base.execution,
      headrooms: base.headrooms,
      portLeases: base.portLeases,
      reach,
      secrets: base.secrets,
      sessionCredentials: base.sessionCredentials,
      sessionStreams: base.sessionStreams,
    };
  },
);

const publishConnectionDescriptor = Effect.fn(
  "DesktopNode.publishConnectionDescriptor",
)(function* (input: NodeApiRuntimeInput) {
  yield* transition(input.context.actor, { type: "ready" });
  const descriptor = yield* LocalConnectionDescriptor;
  yield* Effect.acquireRelease(
    descriptor.acquire({
      descriptor: createConnectionDescriptor(input),
      path: input.paths.connectionDescriptorPath,
    }),
    (resource) => resource.release,
  );
  yield* writeReadiness(input);
});

const publishReadiness = Effect.fn("DesktopNode.publishReadiness")(function* (
  input: NodeApiRuntimeInput,
) {
  yield* measureStartupPhase(
    input.startupTimings,
    "readiness_publish",
    publishConnectionDescriptor(input),
  );
  const readyAt = yield* Clock.monotonicTimeNanos;
  const totalMilliseconds = elapsedMilliseconds(
    input.runtimeStartedAtNanos,
    readyAt,
  );
  yield* recordStartupDuration(input, readyAt);
  yield* recordStartupPhaseDurations(input.startupTimings, totalMilliseconds);
  yield* Effect.logInfo(
    "maia.node.ready",
    new Map<string, unknown>([["instanceId", input.context.instanceId]]),
  );
});

const sessionActivationServices = (
  input: RuntimeInput,
  resources: PiResource &
    Pick<
      LocalRuntimeResources,
      "database" | "discovery" | "executors" | "inspector" | "sessionWorktrees"
    >,
): SessionActivationServices => ({
  ...adoptionGuardOf(resources.discovery, resources.database),
  database: resources.database,
  executors: resources.executors,
  hostAuthority: input.options.hostAuthority,
  inspector: resources.inspector,
  pi: resources.pi,
  runtime: {
    maiaVersion: input.options.version ?? "0.0.0",
    runtimeDirectory: input.paths.runtimeDirectory,
    stateDirectory: input.paths.stateDirectory,
  },
  worktrees: resources.sessionWorktrees,
});

const reconcileBeforeAccept = Effect.fn("DesktopNode.reconcileBeforeAccept")(
  function* (
    input: RuntimeInput,
    resources: PiResource &
      Pick<
        LocalRuntimeResources,
        | "database"
        | "discovery"
        | "executors"
        | "inspector"
        | "portLeases"
        | "sessionCredentials"
        | "sessionWorktrees"
      >,
  ): Effect.fn.Return<void, NodeRuntimeError, Scope.Scope> {
    yield* waitAtTestReconciliationAdmissionBarrier(input.paths);
    yield* failClosedTestReconciliationIfRequested();
    // No runtime survived the previous Node, so neither does its credential.
    yield* resources.sessionCredentials.revokeAtStart;
    yield* reconcileSessionActivations(
      sessionActivationServices(input, resources),
    );
    yield* Effect.forkScoped(resources.database.approvals.expireKept);
    yield* Effect.logInfo("maia.node.session_activations_reconciled");
    yield* resources.portLeases.reconcileAtStart;
  },
);

const runObservedNode = Effect.fn("DesktopNode.runObserved")(function* (
  input: RuntimeInput,
): Effect.fn.Return<void, NodeRuntimeError, NodeRuntimeServices> {
  yield* recordStart;
  yield* Effect.logInfo(
    "maia.node.starting",
    new Map<string, unknown>([
      ["profile", input.paths.profile],
      ["transport", input.paths.transport],
    ]),
  );
  const prerequisites = yield* acquireLocalResources(input);
  yield* reconcileBeforeAccept(input, prerequisites);
  const resources = yield* measureStartupPhase(
    input.startupTimings,
    "local_server",
    listenNodeApi(input, prerequisites),
  );
  const nodeApiInput = { ...input, nodeApi: resources.nodeApi };
  yield* waitAtTestStartupBarrier(input.paths);
  if (yield* Deferred.isDone(input.context.stopped)) return;
  yield* startSessionWakes({ ...resources, input });
  yield* startSweeps(resources.database);
  yield* publishReadiness(nodeApiInput);
  yield* announceReady(input, resources.database);
  yield* Deferred.await(input.context.stopped).pipe(
    Effect.raceFirst(resources.terminal.failure),
    untilStopped(resources.database),
  );
});

const resolveRuntimeInput = Effect.fn("DesktopNode.resolveInput")(function* (
  options: InternalRunDesktopNodeOptions,
): Effect.fn.Return<ResolvedRuntimeInput, NodeRuntimeError, ProfilePaths> {
  const pathsService = yield* ProfilePaths;
  const runtimeStartedAtNanos = yield* Clock.monotonicTimeNanos;
  const startupTimings = new Map<StartupPhase, number>();
  const startedAt = DateTime.formatIso(yield* DateTime.now);
  const paths = yield* measureStartupPhase(
    startupTimings,
    "profile_paths",
    pathsService.resolve({
      profile: options.profile ?? "default",
      ...(options.runtimeRootOverride === undefined
        ? {}
        : { runtimeRootOverride: options.runtimeRootOverride }),
    }),
  );
  return {
    executorEnvironment: yield* executorEnvironmentOf(
      options.nodeExecutablePath,
      process.env,
    ).pipe(Effect.provide(NodeFileSystem.layer)),
    options,
    paths,
    runtimeStartedAtNanos,
    startedAt,
    startupTimings,
  } satisfies ResolvedRuntimeInput;
});

const releaseProfileLock = Effect.fn("DesktopNode.releaseProfileLock")(
  function* (
    resource: InstanceLockResource,
    gate: ProfileLockReleaseGate,
    io: DesktopNodeIo,
  ): Effect.fn.Return<void> {
    if (gate.safe) {
      yield* resource.release;
      return;
    }
    yield* Effect.logError(
      "maia.node.lock_retained_for_unsettled_telemetry",
      new Map<string, unknown>([["code", "resource_cleanup_failed"]]),
    );
    yield* writeEmergencyDiagnostic(
      io,
      "maia.node.lock_retained_for_unsettled_telemetry",
    );
  },
);

const acquireProfileLock = Effect.fn("DesktopNode.acquireProfileLock")(
  function* (
    input: RuntimeInput,
    gate: ProfileLockReleaseGate,
  ): Effect.fn.Return<void, NodeRuntimeError, InstanceLock | Scope.Scope> {
    const lock = yield* InstanceLock;
    yield* Effect.acquireRelease(
      measureStartupPhase(
        input.startupTimings,
        "profile_lock",
        lock.acquire(input.paths, {
          instanceId: input.context.instanceId,
          pid: process.pid,
          startedAt: input.startedAt,
        }),
      ),
      (resource) => releaseProfileLock(resource, gate, input.options.io),
    );
    if (input.options.afterProfileLock !== undefined) {
      yield* input.options.afterProfileLock(input.paths.profile);
    }
  },
);

const preloadDatabaseRuntime = Effect.fn("DesktopNode.preloadDatabaseRuntime")(
  function* (input: RuntimeInput) {
    const database = yield* NodeDatabase;
    yield* measureStartupPhase(
      input.startupTimings,
      "database_runtime",
      database.preload,
    );
  },
);

const finalizeNodeObservability = Effect.fn(
  "DesktopNode.finalizeObservability",
)(function* (
  drain: Effect.Effect<void>,
  gate: ProfileLockReleaseGate,
  io: DesktopNodeIo,
) {
  const drained = yield* drain.pipe(
    Effect.interruptible,
    Effect.timeoutOption("500 millis"),
  );
  if (Option.isSome(drained)) return;
  gate.safe = false;
  yield* Effect.logError(
    "maia.node.telemetry_drain_deadline",
    new Map<string, unknown>([["code", "resource_cleanup_failed"]]),
  );
  yield* writeEmergencyDiagnostic(io, "maia.node.telemetry_drain_deadline");
});

const acquireNodeObservability = Effect.fn("DesktopNode.acquireObservability")(
  function* (input: RuntimeInput, gate: ProfileLockReleaseGate) {
    const telemetryScope = yield* Scope.make("sequential");
    yield* Effect.addFinalizer((exit) => Scope.close(telemetryScope, exit));
    const observability = yield* makeNodeObservability(
      input.paths.observabilityPath,
    );
    yield* Scope.addFinalizer(
      telemetryScope,
      finalizeNodeObservability(observability.drain, gate, input.options.io),
    );
    return yield* Layer.buildWithScope(observability.layer, telemetryScope);
  },
);

const runNodeResources = Effect.fn("DesktopNode.runResources")(function* (
  resolved: ResolvedRuntimeInput,
): Effect.fn.Return<void, NodeRuntimeError, NodeRuntimeServices> {
  const context = yield* acquireRuntimeContext;
  const lockReleaseGate: ProfileLockReleaseGate = { safe: true };
  const input = {
    ...resolved,
    context,
    lockReleaseGate,
  } satisfies RuntimeInput;
  yield* Effect.all(
    [acquireProfileLock(input, lockReleaseGate), preloadDatabaseRuntime(input)],
    { concurrency: 2, discard: true },
  );
  const observabilityContext = yield* measureStartupPhase(
    input.startupTimings,
    "observability",
    acquireNodeObservability(input, lockReleaseGate),
  );
  yield* runObservedNode(input).pipe(
    Effect.onInterrupt(() => input.context.requestStop),
    Effect.scoped,
    Effect.withSpan("maia.node.desktop", {
      attributes: { profile: input.paths.profile },
    }),
    Effect.withSpan("maia.node.runtime", { root: true }),
    Effect.provide(observabilityContext),
  );
});

const desktopProgram = Effect.fn("DesktopNode.program")(function* (
  options: InternalRunDesktopNodeOptions,
): Effect.fn.Return<
  void,
  NodeRuntimeError,
  | InstalledHarnessScanner
  | InstanceLock
  | LocalConnectionDescriptor
  | LocalCredential
  | NodeApiServer
  | NodeDatabase
  | ProcessResourceManager
  | ProfilePaths
  | RepositoryInspector
  | Scope.Scope
> {
  const resolved = yield* resolveRuntimeInput(options);
  yield* runNodeResources(resolved).pipe(Effect.scoped);
});

const runDesktopNodeInternal = Effect.fn("DesktopNode.run")(function* (
  options: InternalRunDesktopNodeOptions,
): Effect.fn.Return<void, NodeRuntimeError> {
  const resources =
    options[testProcessResources] ?? (yield* processResourceLayer(options));
  const hostAuthority =
    options.hostAuthority ?? (yield* hostAuthorityFromSettings);
  const definitions =
    options.definitions ??
    (yield* AgentDefinitionResolver.pipe(
      Effect.provide(AgentDefinitionResolver.layer(SHIPPED_AGENT_DEFINITIONS)),
    ));
  yield* desktopProgram({ ...options, definitions, hostAuthority }).pipe(
    Effect.scoped,
    Effect.provide(runtimeLayer(resources, options.installedHarnessStartup)),
  );
});

const captureInstalledHarnessStartup = () =>
  Object.freeze({
    pathValue: process.env.PATH ?? "",
    platform: process.platform,
  });

const executionCommandTestEnabled = (): boolean =>
  process.env.MAIA_TEST_MODE === "1" &&
  process.env.MAIA_NODE_TEST_EXECUTION_COMMAND === "1";

export const runDesktopNode = (
  options: RunDesktopNodeOptions,
): Effect.Effect<void, NodeRuntimeError> =>
  executionCommandTestEnabled()
    ? withExecutionCommandSourceCandidateTestAuthority((authority) =>
        runDesktopNodeInternal({
          ...options,
          executionCommandSourceCandidateTestAuthority: authority,
          installedHarnessStartup: captureInstalledHarnessStartup(),
        }),
      )
    : runDesktopNodeInternal({
        ...options,
        installedHarnessStartup: captureInstalledHarnessStartup(),
      });

export const runDesktopNodeWithExecutionCommandTestAuthority = (
  options: RunDesktopNodeOptions,
): Effect.Effect<void, NodeRuntimeError> =>
  withExecutionCommandSourceCandidateTestAuthority((authority) =>
    runDesktopNodeInternal({
      ...options,
      executionCommandSourceCandidateTestAuthority: authority,
      installedHarnessStartup: captureInstalledHarnessStartup(),
    }),
  );

/**
 * For tests: a whole Node whose Codex CLI and Claude Code Sessions run on the
 * given executor runtimes instead of the approved vendor binaries, over the
 * given host. The package entry does not export it, so the `maia-node`
 * executable cannot reach it.
 */
export const runDesktopNodeWithExecutors = (
  options: RunDesktopNodeOptions,
  executorRuntimes: MakeExecutorRuntimes,
  host: TestNodeHost,
): Effect.Effect<void, NodeRuntimeError> =>
  runDesktopNodeInternal({
    ...options,
    ...(host.projectCommands === true
      ? withExecutionCommandSourceCandidateTestAuthority((authority) => ({
          executionCommandSourceCandidateTestAuthority: authority,
        }))
      : {}),
    installedHarnessStartup: captureInstalledHarnessStartup(),
    [testExecutorRuntimes]: executorRuntimes,
    [testHostCapacity]: host.capacity,
    ...(host.processResources === undefined
      ? {}
      : { [testProcessResources]: host.processResources }),
    ...(host.secrets === undefined ? {} : { [testSecrets]: host.secrets }),
  });
