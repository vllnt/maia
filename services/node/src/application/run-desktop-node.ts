import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { resolveLocalNodeControlEndpointAddress } from "@maiaos/local-ipc";
import {
  LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
  type LocalNodeConnectionDescriptor,
  localNodeConnectionDescriptorSchema,
  type LocalNodeReadyRecord,
  localNodeReadyRecordSchema,
  type LocalNodeStatusResult,
  MAIA_PROTOCOL_VERSION,
  MAX_LOCAL_NODE_STARTUP_RECORD_BYTES,
} from "@maiaos/protocol";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Scope,
} from "effect";
import { type ActorRefFrom, createActor } from "xstate";

import { makeAdminMonitorSnapshotReader } from "../admin-monitor/application-projection.js";
import { makeAdminMonitorApplicationReads } from "../admin-monitor/application-reads.js";
import {
  type AdminMonitorService,
  makeAdminMonitorService,
} from "../admin-monitor/service.js";
import { ExecutionCommandRunner } from "../execution/command-runner.js";
import { ExecutionFileReader } from "../execution/file-reader.js";
import { ExecutionSelection } from "../execution/service.js";
import {
  hasExecutionCommandSourceCandidateTestAuthority,
  withExecutionCommandSourceCandidateTestAuthority,
} from "../execution/source-candidate-authority.js";
import {
  type ExecutionWorktreeGitAdapter,
  makeExecutionWorktreeGitAdapter,
} from "../execution/worktree-git-adapter.js";
import {
  type CodexRuntime,
  makeCodexRuntimeServiceForManager,
} from "../harness/codex/service.js";
import { InstalledHarnessScanner } from "../harness/installed/scan.js";
import type { PiManagedRuntimeService } from "../harness/pi-managed/service.js";
import { resolveManagedPiWorkerArtifact } from "../harness/pi-managed/session-launch.js";
import { makePiManagedRuntimeService } from "../harness/pi-managed/session-service.js";
import {
  makePiRpcRuntimeService,
  type PiRpcRuntimeService,
} from "../harness/pi-rpc/session-launch.js";
import {
  describeNodeLifecycle,
  type NodeLifecycleEvent,
  nodeLifecycleMachine,
} from "../lifecycle/node-machine.js";
import { RepositoryInspector } from "../project-workspace/repository/inspector.js";
import { makeProviderPoolStore } from "../provider/pool-store.js";
import {
  makeProviderPoolService,
  type ProviderPoolService,
} from "../provider/service.js";
import { LocalConnectionDescriptor } from "../runtime/connection-descriptor.js";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../runtime/errors.js";
import {
  InstanceLock,
  type InstanceLockResource,
} from "../runtime/instance-lock.js";
import {
  LocalCredential,
  type LocalCredentialResource,
} from "../runtime/local-credential.js";
import { LocalServer, type LocalServerInput } from "../runtime/local-server.js";
import {
  type LifecycleMetricState,
  makeNodeObservability,
  recordRuntimeStartupDuration,
  recordStart,
  recordStartupPhaseDurations,
  recordTransition,
  type StartupPhase,
} from "../runtime/observability.js";
import { makeDarwinCompatibilitySourceCandidateLayer } from "../runtime/process/resource/darwin-source-candidate-layer.js";
import { withCodexIntegrationAuthorization } from "../runtime/process/resource/integration-authorization-manager.js";
import { readEmbeddedManagedPiWorkerReleaseIdentity } from "../runtime/process/resource/managed-pi-artifact.js";
import type { NativeProcessHostReleaseIdentity } from "../runtime/process/resource/native-host-release-identity.js";
import { ProcessResourceManager } from "../runtime/process/resource/service.js";
import { makeTestRuntimeProcessResourceLayer } from "../runtime/process/resource/test-runtime-layer.js";
import { makeWindowsSourceCandidateLayer } from "../runtime/process/resource/windows-source-candidate-layer.js";
import {
  ProfilePaths,
  type ResolvedProfilePaths,
} from "../runtime/profile-paths.js";
import {
  reconcileSessionActivations,
  type SessionActivationServices,
} from "../session/application/activation.js";
import { writeSessionReconciliationBarrier } from "../session/application/testing/activation-barrier.js";
import {
  makeSessionRuntimeAdmission,
  type SessionRuntimeAdmission,
} from "../session/runtime/admission.js";
import { withTurnSourceCandidateTestAuthority } from "../session/turn/application/source-candidate-authority.js";
import {
  type DatabaseHealth,
  NodeDatabase,
  type NodeDatabaseResource,
} from "../storage/node-database.js";
import {
  type LiveTerminalRuntimeService,
  makeLiveTerminalRuntime,
} from "../terminal/live-service.js";

import {
  executeLocalControlRequest,
  type LocalControlCommandContext,
} from "./control-request.js";

export type DesktopNodeIo = {
  readonly stderr: (text: string) => void;
  readonly stdout: (text: string) => void;
};

export type RunDesktopNodeOptions = {
  readonly io: DesktopNodeIo;
  readonly nativeProcessHostIdentity?: NativeProcessHostReleaseIdentity;
  readonly nodeExecutablePath?: string;
  readonly profile?: string;
  readonly runtimeRootOverride?: string;
  readonly version?: string;
};

type InternalRunDesktopNodeOptions = RunDesktopNodeOptions & {
  readonly executionCommandSourceCandidateTestAuthority?: unknown;
  readonly installedHarnessStartup: {
    readonly pathValue: string;
    readonly platform: NodeJS.Platform;
  };
  readonly turnSourceCandidateTestAuthority?: unknown;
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
  readonly codex: CodexRuntime["Service"];
  readonly database: NodeDatabaseResource;
  readonly execution: ExecutionSelection["Service"];
  readonly inspector: RepositoryInspector["Service"];
  readonly installedHarnesses: InstalledHarnessScanner["Service"];
  readonly manager: ProcessResourceManager["Service"];
  readonly monitor: AdminMonitorService;
  readonly pi: PiManagedRuntimeService;
  readonly piRpc: PiRpcRuntimeService;
  readonly providerPools: ProviderPoolService;
  readonly secret: LocalCredentialResource;
  readonly server: LocalServer["Service"];
  readonly terminal: LiveTerminalRuntimeService;
};
type MonitorResourceInput = Pick<
  LocalRuntimeResources,
  "codex" | "database" | "execution" | "inspector" | "manager" | "pi"
>;

type NodeRuntimeServices =
  | InstalledHarnessScanner
  | InstanceLock
  | LocalConnectionDescriptor
  | LocalCredential
  | LocalServer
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
    LocalServer.layer,
    NodeDatabase.layer,
    RepositoryInspector.layer,
  ).pipe(Layer.provideMerge(processResources));

const productionProcessResourceLayer = (
  options: InternalRunDesktopNodeOptions,
): Layer.Layer<ProcessResourceManager, NodeRuntimeError> => {
  const identity = options.nativeProcessHostIdentity;
  const nodeExecutablePath = options.nodeExecutablePath;
  if (identity === undefined || nodeExecutablePath === undefined) {
    return ProcessResourceManager.layer;
  }
  if (identity.targetTriple === "darwin-arm64") {
    return makeDarwinCompatibilitySourceCandidateLayer({
      identity,
      nodeExecutablePath,
    });
  }
  if (identity.targetTriple === "win32-x64") {
    return makeWindowsSourceCandidateLayer({ identity, nodeExecutablePath });
  }
  return ProcessResourceManager.layer;
};

const processResourceLayer = (options: InternalRunDesktopNodeOptions) => {
  const identity = options.nativeProcessHostIdentity;
  const nodeExecutablePath = options.nodeExecutablePath;
  const runtimeRoot = options.runtimeRootOverride;
  return runtimeRoot === undefined
    ? Effect.succeed(productionProcessResourceLayer(options))
    : makeTestRuntimeProcessResourceLayer({
        ...(identity === undefined ? {} : { identity }),
        ...(nodeExecutablePath === undefined ? {} : { nodeExecutablePath }),
        runtimeRoot,
      });
};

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
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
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
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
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
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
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
    process.env.MAIA_NODE_TEST_MODE !== "1" ||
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

const createStatus = (
  input: RuntimeInput,
  databaseHealth: DatabaseHealth,
  manager: ProcessResourceManager["Service"],
) =>
  Effect.fn("DesktopNode.status")(function* () {
    const processResources = yield* manager.health;
    return {
      instanceId: input.context.instanceId,
      lifecycle: describeNodeLifecycle(input.context.actor.getSnapshot().value),
      method: "node.status",
      pid: process.pid,
      processResources,
      profile: input.paths.profile,
      startedAt: input.startedAt,
      storage: databaseHealth,
    } satisfies LocalNodeStatusResult;
  });

const createReadyRecord = (input: RuntimeInput): LocalNodeReadyRecord =>
  localNodeReadyRecordSchema.parse({
    endpoint: {
      address: input.paths.endpointAddress,
      transport: input.paths.transport,
    },
    instanceId: input.context.instanceId,
    kind: "maia.node.ready",
    lifecycle: "ready",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    startedAt: input.startedAt,
  });

const createConnectionDescriptor = (
  input: RuntimeInput,
): LocalNodeConnectionDescriptor =>
  localNodeConnectionDescriptorSchema.parse({
    controlEndpoint: {
      address: resolveLocalNodeControlEndpointAddress({
        endpointAddress: input.paths.endpointAddress,
        runtimeDirectory: input.paths.runtimeDirectory,
        transport: input.paths.transport,
      }),
      transport: input.paths.transport,
    },
    credentialPath: input.paths.credentialPath,
    descriptorVersion: LOCAL_NODE_CONNECTION_DESCRIPTOR_VERSION,
    endpoint: {
      address: input.paths.endpointAddress,
      transport: input.paths.transport,
    },
    instanceId: input.context.instanceId,
    kind: "maia.node.connection",
    lifecycle: "ready",
    lifecycleOwner: "desktop",
    pid: process.pid,
    profile: input.paths.profile,
    protocolVersion: MAIA_PROTOCOL_VERSION,
    startedAt: input.startedAt,
  });

const writeReadiness = (input: RuntimeInput) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "internal_error",
        "Could not write the Maia node readiness record.",
      ),
    try: () => {
      const output = `${JSON.stringify(createReadyRecord(input))}\n`;
      if (Buffer.byteLength(output) > MAX_LOCAL_NODE_STARTUP_RECORD_BYTES) {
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
      databaseService.acquire(input.paths),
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

type LocalServerResources = {
  readonly codex: CodexRuntime["Service"];
  readonly database: NodeDatabaseResource;
  readonly execution: ExecutionSelection["Service"];
  readonly executionCommand?: ExecutionCommandRunner["Service"];
  readonly executionFileReader?: ExecutionFileReader["Service"];
  readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  readonly input: RuntimeInput;
  readonly inspector: RepositoryInspector["Service"];
  readonly installedHarnesses: InstalledHarnessScanner["Service"];
  readonly manager: ProcessResourceManager["Service"];
  readonly monitor: AdminMonitorService;
  readonly pi: PiManagedRuntimeService;
  readonly piRpc: PiRpcRuntimeService;
  readonly providerPools: ProviderPoolService;
  readonly secret: LocalCredentialResource;
  readonly terminal: LiveTerminalRuntimeService;
};

const controlServices = (resources: LocalServerResources) => ({
  codex: resources.codex,
  database: resources.database,
  execution: resources.execution,
  ...(resources.executionCommand === undefined
    ? {}
    : { executionCommand: resources.executionCommand }),
  ...(resources.executionFileReader === undefined
    ? {}
    : { executionFileReader: resources.executionFileReader }),
  executionWorktree: resources.executionWorktree,
  installedHarnesses: resources.installedHarnesses,
  maiaVersion: resources.input.options.version ?? "0.0.0",
  manager: resources.manager,
  monitor: resources.monitor,
  pi: resources.pi,
  piRpc: resources.piRpc,
  profile: resources.input.paths.profile,
  providerPools: resources.providerPools,
  runtimeDirectory: resources.input.paths.runtimeDirectory,
  stateDirectory: resources.input.paths.stateDirectory,
  terminal: resources.terminal,
  ...(resources.input.options.turnSourceCandidateTestAuthority === undefined
    ? {}
    : {
        turnSourceCandidateTestAuthority:
          resources.input.options.turnSourceCandidateTestAuthority,
      }),
});

const executeControlRequest = (
  resources: LocalServerResources,
  request: Parameters<typeof executeLocalControlRequest>[1],
  context: LocalControlCommandContext,
) =>
  executeLocalControlRequest(controlServices(resources), request, context).pipe(
    Effect.provideService(RepositoryInspector, resources.inspector),
  );

const makeLocalServerInput = (
  resources: LocalServerResources,
): LocalServerInput => ({
  executeControlRequest: (request, commandId, invocationCredential) =>
    executeControlRequest(resources, request, {
      commandId,
      ...(invocationCredential === undefined ? {} : { invocationCredential }),
    }),
  localCredential: resources.secret.token,
  paths: resources.input.paths,
  requestForce: resources.input.context.requestForce,
  requestStop: resources.input.context.requestStop,
  status: createStatus(
    resources.input,
    resources.database.health,
    resources.manager,
  ),
});

const acquireRuntimeServices = Effect.fn("DesktopNode.acquireRuntimeServices")(
  function* () {
    const server = yield* LocalServer;
    const inspector = yield* RepositoryInspector;
    const manager = yield* ProcessResourceManager;
    const installedHarnesses = yield* InstalledHarnessScanner;
    return { inspector, installedHarnesses, manager, server };
  },
);

const listenLocalServer = (
  input: RuntimeInput,
  resources: LocalRuntimeResources & {
    readonly executionWorktree: ExecutionWorktreeGitAdapter["Service"];
  },
) =>
  measureStartupPhase(
    input.startupTimings,
    "local_server",
    resources.server.listen(makeLocalServerInput({ ...resources, input })),
  );

type LocalResourceRequirements =
  | InstalledHarnessScanner
  | LocalCredential
  | LocalServer
  | NodeDatabase
  | ProcessResourceManager
  | RepositoryInspector
  | Scope.Scope;

const codexAuthorizationEnabled = (input: RuntimeInput): boolean =>
  (input.options.runtimeRootOverride === undefined &&
    input.options.nativeProcessHostIdentity?.targetTriple === "darwin-arm64") ||
  (process.env.MAIA_NODE_TEST_MODE === "1" &&
    process.env.MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION === "1");

const codexWorkspaceWriteEnabled = (input: RuntimeInput): boolean =>
  input.options.turnSourceCandidateTestAuthority !== undefined &&
  process.env.MAIA_NODE_TEST_MODE === "1" &&
  process.env.MAIA_NODE_TEST_CODEX_WORKSPACE_WRITE === "1";

const acquireCodexResources = Effect.fn("DesktopNode.acquireCodexResources")(
  function* (
    input: RuntimeInput,
    baseManager: ProcessResourceManager["Service"],
    admission: SessionRuntimeAdmission,
  ): Effect.fn.Return<
    {
      readonly codex: CodexRuntime["Service"];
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
    const codex = yield* makeCodexRuntimeServiceForManager(
      manager,
      codexWorkspaceWriteEnabled(input)
        ? { admission, sandboxMode: "workspace-write" }
        : { admission },
    );
    return { codex, manager };
  },
);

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
    status: createStatus(input, resources.database.health, resources.manager)(),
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

const acquireLocalPrerequisites = Effect.fn("DesktopNode.acquirePrerequisites")(
  function* (input: RuntimeInput) {
    const { manager: baseManager, ...runtime } =
      yield* acquireRuntimeServices();
    const storage = yield* acquireStorageAndCredential(input);
    const execution = yield* acquireExecutionSelection(
      storage.database,
      runtime.inspector,
    );
    const sessionAdmission = yield* makeSessionRuntimeAdmission();
    const codexResources = yield* acquireCodexResources(
      input,
      baseManager,
      sessionAdmission,
    );
    return { codexResources, execution, runtime, sessionAdmission, storage };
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
        manager: base.codexResources.manager,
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
    manager: base.codexResources.manager,
  });
  return {
    ...(executionCommand === undefined ? {} : { executionCommand }),
    ...(executionFileReader === undefined ? {} : { executionFileReader }),
    executionWorktree,
  };
});

const acquireLiveTerminal = (base: LocalPrerequisites) =>
  makeLiveTerminalRuntime({
    database: base.storage.database,
    inspector: base.runtime.inspector,
    manager: base.codexResources.manager,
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

const acquirePiExtensions = Effect.fn("DesktopNode.acquirePiExtensions")(
  function* (base: LocalPrerequisites) {
    const piRpc = yield* makePiRpcRuntimeService(
      {
        database: base.storage.database,
        installedHarnesses: base.runtime.installedHarnesses,
        manager: base.codexResources.manager,
      },
      { admission: base.sessionAdmission },
    );
    const providerPools = yield* acquireProviderPools(base);
    const managedPiRelease = readEmbeddedManagedPiWorkerReleaseIdentity();
    const artifact = yield* managedPiRelease === undefined
      ? resolveManagedPiWorkerArtifact()
      : resolveManagedPiWorkerArtifact(managedPiRelease);
    const pi = yield* makePiManagedRuntimeService(
      {
        artifact,
        database: base.storage.database,
        manager: base.codexResources.manager,
        providerLeases: providerPools.leases,
      },
      { admission: base.sessionAdmission },
    );
    return { pi, piRpc, providerPools };
  },
);

const acquireLocalExtensions = Effect.fn("DesktopNode.acquireExtensions")(
  function* (input: RuntimeInput, base: LocalPrerequisites) {
    const { pi, piRpc, providerPools } = yield* acquirePiExtensions(base);
    const terminal = yield* acquireLiveTerminal(base);
    const executionCandidates = yield* acquireExecutionCandidates(input, base);
    const monitor = yield* acquireMonitor(input, {
      codex: base.codexResources.codex,
      database: base.storage.database,
      execution: base.execution,
      inspector: base.runtime.inspector,
      manager: base.codexResources.manager,
      pi,
    });
    return Object.assign(executionCandidates, {
      monitor,
      pi,
      piRpc,
      providerPools: providerPools.service,
      terminal,
    });
  },
);

const acquireLocalResources = Effect.fn("DesktopNode.acquireResources")(
  function* (input: RuntimeInput) {
    const base = yield* acquireLocalPrerequisites(input);
    const extensions = yield* acquireLocalExtensions(input, base);
    return {
      ...base.codexResources,
      ...base.runtime,
      ...base.storage,
      ...extensions,
      execution: base.execution,
    };
  },
);

const publishConnectionDescriptor = Effect.fn(
  "DesktopNode.publishConnectionDescriptor",
)(function* (input: RuntimeInput) {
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
  input: RuntimeInput,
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
  resources: LocalRuntimeResources,
): SessionActivationServices => ({
  codex: resources.codex,
  database: resources.database,
  inspector: resources.inspector,
  pi: resources.pi,
  runtime: {
    maiaVersion: input.options.version ?? "0.0.0",
    runtimeDirectory: input.paths.runtimeDirectory,
    stateDirectory: input.paths.stateDirectory,
  },
  ...(input.options.turnSourceCandidateTestAuthority === undefined
    ? {}
    : {
        turnSourceCandidateTestAuthority:
          input.options.turnSourceCandidateTestAuthority,
      }),
});

const reconcileBeforeAccept = Effect.fn("DesktopNode.reconcileBeforeAccept")(
  function* (
    input: RuntimeInput,
    resources: LocalRuntimeResources,
  ): Effect.fn.Return<void, NodeRuntimeError, Scope.Scope> {
    yield* waitAtTestReconciliationAdmissionBarrier(input.paths);
    yield* failClosedTestReconciliationIfRequested();
    yield* reconcileSessionActivations(
      sessionActivationServices(input, resources),
    );
    yield* Effect.logInfo("maia.node.session_activations_reconciled");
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
  const resources = yield* acquireLocalResources(input);
  yield* reconcileBeforeAccept(input, resources);
  yield* listenLocalServer(input, resources);
  yield* writeSessionReconciliationBarrier(input.paths.runtimeDirectory);
  yield* waitAtTestStartupBarrier(input.paths);
  if (yield* Deferred.isDone(input.context.stopped)) return;
  yield* publishReadiness(input);
  yield* Deferred.await(input.context.stopped).pipe(
    Effect.raceFirst(resources.terminal.failure),
  );
  yield* Effect.logInfo("maia.node.draining");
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
  | LocalServer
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
  const resources = yield* processResourceLayer(options);
  yield* desktopProgram(options).pipe(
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
  process.env.MAIA_NODE_TEST_MODE === "1" &&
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

export const runDesktopNodeWithTurnSourceCandidateTestAuthority = (
  options: RunDesktopNodeOptions,
): Effect.Effect<void, NodeRuntimeError> =>
  withTurnSourceCandidateTestAuthority((authority) =>
    runDesktopNodeInternal({
      ...options,
      installedHarnessStartup: captureInstalledHarnessStartup(),
      turnSourceCandidateTestAuthority: authority,
    }),
  );
