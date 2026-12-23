import { type ChildProcess, spawn } from "node:child_process";
import { Writable } from "node:stream";

import * as NodeStream from "@effect/platform-node-shared/NodeStream";
import { Deferred, Effect, Ref } from "effect";
import * as Semaphore from "effect/Semaphore";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../errors/index.js";
import {
  type ManagedOrdinaryProcess,
  type ManagedProcess,
  type ManagedProcessExit,
  type ProcessCapabilityAvailability,
  type ProcessLaunchAuthorization,
  type ProcessResourceCapability,
  type ProcessResourceLaunchRequest,
  processResourceManagerAuthorizedSpawn,
  type ProcessResourceManagerService,
  processResourcePolicy,
  type ProcessTreeContainment,
  type ResourceValue,
} from "../contract/index.js";
import {
  projectProcessResourceManagerHealth,
  unavailableProcessResourceCapability,
  unsampledProcessResourceObservations,
} from "../manager/index.js";
import {
  linuxProcessGroupContainment,
  OwnedProcessTreeTermination,
  type ProcessGroupKill,
} from "../tree/index.js";

const unavailable = <TValue>(semantic: string): ResourceValue<TValue> => ({
  reason: "not_exposed",
  semantic,
  state: "unavailable",
});

const unavailableCapability = (
  semantic: string,
): ProcessCapabilityAvailability => ({
  reason: "not_exposed",
  semantic,
  state: "unavailable",
});

const testCapability: ProcessResourceCapability = {
  limits: {
    cpuTime: unavailableCapability("test process CPU-time limit"),
    memory: unavailableCapability("test process memory limit"),
    processCount: unavailableCapability("test process-count limit"),
    wallTime: unavailableCapability("test process wall-time limit"),
  },
  metrics: {
    cpuTime: unavailableCapability("test process CPU time"),
    fileDescriptorCount: unavailableCapability("test process file descriptors"),
    ioRead: unavailableCapability("test process I/O reads"),
    ioWrite: unavailableCapability("test process I/O writes"),
    memory: unavailableCapability("test process memory"),
    observedPeakRss: unavailableCapability("test process peak RSS"),
    processCount: unavailableCapability("test process count"),
    rss: unavailableCapability("test process RSS"),
    wallTime: unavailableCapability("test process wall time"),
  },
  survivorCleanup: unavailableCapability(
    "test process fixture survivor cleanup",
  ),
  tier: "vouched_runtime",
};

const writeInput = (
  child: ChildProcess,
  bytes: Uint8Array,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.callback((resume) => {
    if (child.stdin === null || child.stdin.destroyed) {
      resume(
        Effect.fail(
          makeNodeRuntimeError(
            "transport_failed",
            "The test managed-process input is unavailable.",
          ),
        ),
      );
      return;
    }
    child.stdin.write(bytes, (error) => {
      resume(
        error === null || error === undefined
          ? Effect.void
          : Effect.fail(
              makeNodeRuntimeError(
                "transport_failed",
                "The test managed-process input failed.",
              ),
            ),
      );
    });
  });

export type TestProcessResourceManager = {
  readonly manager: ProcessResourceManagerService;
  readonly processes: ReadonlyMap<string, ChildProcess>;
};

type TestProcessResourceManagerOptions = {
  readonly admitRequest?: (
    request: ProcessResourceLaunchRequest,
  ) => Effect.Effect<ProcessResourceLaunchRequest, NodeRuntimeError>;
  readonly authorizeRequest?: (
    request: ProcessResourceLaunchRequest,
    authorization?: ProcessLaunchAuthorization,
  ) => Effect.Effect<ProcessLaunchAuthorization, NodeRuntimeError>;
  readonly killProcessGroup?: ProcessGroupKill;
  readonly maximumActiveProcesses?: number;
  readonly reportUnknownCleanup?: boolean;
};

type TestSpawnContext = {
  readonly capacity?: Semaphore.Semaphore;
  readonly fencedCapacity: Ref.Ref<number>;
  nextAuthorizedTree: number;
  readonly options?: TestProcessResourceManagerOptions;
  readonly processes: Map<string, ChildProcess>;
};

type TestCapacityPermit = {
  readonly disposition: Ref.Ref<"fenced" | "held" | "released">;
};

const ignoreReadable = (): void => undefined;

/**
 * Node discards the stdout and stderr of a child that nobody listens to once
 * it exits, so a reader that attaches after the exit sees empty streams behind
 * a clean exit code. A `readable` listener from the spawn on keeps the output
 * buffered, paused and back-pressured until the reader arrives, as the native
 * host's queues do. It must attach in the same synchronous step as the spawn:
 * no later point is free of a racing exit.
 */
const retainOutput = (child: ChildProcess): ChildProcess => {
  child.stdout?.on("readable", ignoreReadable);
  child.stderr?.on("readable", ignoreReadable);
  return child;
};

const ignoreInputError = (): void => undefined;

/**
 * A child that is stopping, or that closed its input, breaks the pipe under a
 * pending write. Node reports that both to the write's callback, which fails
 * the write with `transport_failed`, and as an `error` event on the stream,
 * which with no listener becomes an uncaught exception. The listener leaves
 * the callback as the one report.
 */
const reportInputErrorsThroughWrites = (child: ChildProcess): ChildProcess => {
  child.stdin?.on("error", ignoreInputError);
  return child;
};

/**
 * On Linux an authorized target starts behind a gate: a shell that leads a
 * new process group, waits for one line on descriptor 3 and then becomes
 * the target. The manager records the group with START before it
 * opens the gate, so a Node that dies at any point leaves either a record
 * that can prove the tree ended, or a target that never ran: a closed gate
 * ends the shell.
 */
const LAUNCH_GATE = 'read -r _ <&3 || exit 125; exec 3<&-; exec "$0" "$@"';

const gatedTestLaunch = process.platform === "linux";

const spawnTestChild = (
  request: ProcessResourceLaunchRequest,
  gated: boolean,
) => {
  const options = {
    cwd: request.workingDirectory,
    detached: process.platform !== "win32",
    env: request.environment,
    shell: false,
    windowsHide: true,
  };
  const input = request.standardInput === "pipe" ? "pipe" : "ignore";
  const child = retainOutput(
    gated
      ? spawn(
          "/bin/sh",
          ["-c", LAUNCH_GATE, request.executable, ...request.arguments_],
          { ...options, stdio: [input, "pipe", "pipe", "pipe"] },
        )
      : spawn(request.executable, request.arguments_, {
          ...options,
          stdio: [input, "pipe", "pipe"],
        }),
  );
  return reportInputErrorsThroughWrites(child);
};

/** Opens the gate, or closes it so the shell ends without running the target. */
const releaseLaunchGate = (child: ChildProcess | undefined, open: boolean) =>
  Effect.sync(() => {
    const gate = child?.stdio[3];
    if (!(gate instanceof Writable)) return;
    if (open) gate.end("\n");
    else gate.destroy();
  });

const observeTestExit = (child: ChildProcess) => {
  const exit = Deferred.makeUnsafe<ManagedProcessExit, NodeRuntimeError>();
  const complete = (value: ManagedProcessExit): void => {
    Deferred.doneUnsafe(exit, Effect.succeed(value));
  };
  child.once("error", () => {
    complete({ reason: "host_failed", state: "failed" });
  });
  child.once("exit", (code, signal) => {
    complete({ code, signal, state: "exited" });
  });
  child.once("close", (code, signal) => {
    complete({ code, signal, state: "exited" });
  });
  return Deferred.await(exit);
};

const makeTestTermination = (
  child: ChildProcess,
  options: TestProcessResourceManagerOptions | undefined,
) => {
  const termination = new OwnedProcessTreeTermination(
    child,
    options?.killProcessGroup,
    process.platform !== "win32",
  );
  child.once("exit", () => {
    void termination.run();
  });
  return termination
    .effect()
    .pipe(
      Effect.map((failure) =>
        failure === undefined || options?.reportUnknownCleanup !== true
          ? ({ proof: "cooperative_group_complete", state: "clean" } as const)
          : ({ reason: "cleanup_unknown", state: "unknown" } as const),
      ),
    );
};

const testMetrics = () => {
  const metric = unavailable<number>("test process metric");
  return {
    cpuTimeMilliseconds: metric,
    fileDescriptorCount: metric,
    ioReadBytes: metric,
    ioWriteBytes: metric,
    memoryBytes: metric,
    observedPeakRssBytes: metric,
    processCount: metric,
    rssBytes: metric,
    wallTimeMilliseconds: metric,
  };
};

const testSnapshot = (treeId: string) => ({
  capability: testCapability,
  cleanup: { state: "active" as const },
  exit: { state: "running" as const },
  host: testMetrics(),
  observedAt: new Date().toISOString(),
  target: testMetrics(),
  treeId,
});

const testSamplingDiagnostics = () => {
  const metrics = testMetrics();
  return {
    host: {
      cpuTimeMilliseconds: metrics.cpuTimeMilliseconds,
      fileDescriptorCount: metrics.fileDescriptorCount,
      observedPeakRssBytes: metrics.observedPeakRssBytes,
    },
    observedAtMilliseconds: [],
    retainedSampleCount: 0,
    sampleCount: 0,
  };
};

const processOutput = (
  stream: NonNullable<ChildProcess["stdout"]>,
  label: "stderr" | "stdout",
) =>
  NodeStream.fromReadable<Uint8Array, NodeRuntimeError>({
    evaluate: () => stream,
    onError: () =>
      makeNodeRuntimeError(
        "transport_failed",
        `The test managed-process ${label} stream failed.`,
      ),
  });

const testStandardInput = (child: ChildProcess) => ({
  close: Effect.sync(() => {
    child.stdin?.end();
  }),
  write: (bytes: Uint8Array) => writeInput(child, bytes),
});

/**
 * A managed process whose streams, input, exit and stop a test supplies, with
 * the test tier's capability and no samples. No child stands behind it unless
 * the caller put one there.
 */
export const makeScriptedTestProcess = (
  parts: Pick<
    ManagedOrdinaryProcess,
    | "exit"
    | "standardError"
    | "standardInput"
    | "standardOutput"
    | "terminate"
    | "treeId"
  >,
): ManagedOrdinaryProcess => ({
  capability: testCapability,
  control: "process",
  latestSnapshot: Effect.succeed(testSnapshot(parts.treeId)),
  recentSnapshots: Effect.succeed([]),
  samplingDiagnostics: Effect.succeed(testSamplingDiagnostics()),
  ...parts,
});

const makeManagedTestProcess = (input: {
  readonly child: ChildProcess;
  readonly exit: ManagedProcess["exit"];
  readonly request: ProcessResourceLaunchRequest;
  readonly standardError: NonNullable<ChildProcess["stderr"]>;
  readonly standardOutput: NonNullable<ChildProcess["stdout"]>;
  readonly terminate: ManagedOrdinaryProcess["terminate"];
  readonly treeId: string;
}): ManagedOrdinaryProcess =>
  makeScriptedTestProcess({
    exit: input.exit,
    standardError: processOutput(input.standardError, "stderr"),
    ...(input.request.standardInput === "pipe"
      ? { standardInput: testStandardInput(input.child) }
      : {}),
    standardOutput: processOutput(input.standardOutput, "stdout"),
    terminate: input.terminate,
    treeId: input.treeId,
  });

const unavailableTestOutput = (child: ChildProcess) => {
  child.kill("SIGKILL");
  return Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The test managed-process output is unavailable.",
    ),
  );
};

const releaseSpawnedTestProcess = (
  context: TestSpawnContext,
  treeId: string,
  terminate: ManagedOrdinaryProcess["terminate"],
) =>
  terminate.pipe(
    Effect.ensuring(
      Effect.sync(() => {
        context.processes.delete(treeId);
      }),
    ),
    Effect.asVoid,
    Effect.orDie,
  );

const reserveTestCapacity = Effect.fn(
  "TestProcessResourceManager.reserveCapacity",
)(function* (
  context: TestSpawnContext,
): Effect.fn.Return<TestCapacityPermit, NodeRuntimeError> {
  if (context.capacity === undefined) {
    return {
      disposition: yield* Ref.make<"fenced" | "held" | "released">("released"),
    };
  }
  const acquired = yield* context.capacity.takeIfAvailable(1);
  if (!acquired) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "saturated",
        "The test process fixture reached its active-process bound.",
        true,
      ),
    );
  }
  return {
    disposition: yield* Ref.make<"fenced" | "held" | "released">("held"),
  };
});

const releaseTestCapacity = Effect.fn(
  "TestProcessResourceManager.releaseCapacity",
)(function* (context: TestSpawnContext, permit: TestCapacityPermit) {
  if (context.capacity === undefined) return;
  const release = yield* Ref.modify(permit.disposition, (disposition) => [
    disposition === "held",
    disposition === "held" ? "released" : disposition,
  ]);
  if (release) yield* context.capacity.release(1);
});

const fenceTestCapacity = Effect.fn("TestProcessResourceManager.fenceCapacity")(
  function* (context: TestSpawnContext, permit: TestCapacityPermit) {
    const fenced = yield* Ref.modify(permit.disposition, (disposition) => [
      disposition === "held",
      disposition === "held" ? "fenced" : disposition,
    ]);
    if (fenced) yield* Ref.update(context.fencedCapacity, (count) => count + 1);
  },
);

const admitSpawnRequest = (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
) =>
  context.options?.admitRequest === undefined
    ? Effect.succeed(request)
    : context.options.admitRequest(request);

const requireAdmittedTestSpawn = Effect.fn(
  "TestProcessResourceManager.requireAdmittedSpawn",
)(function* (
  context: TestSpawnContext,
  capacityPermit: TestCapacityPermit,
  request: ProcessResourceLaunchRequest,
) {
  const admitted = yield* Effect.result(admitSpawnRequest(context, request));
  if (admitted._tag === "Success") return admitted.success;
  yield* releaseTestCapacity(context, capacityPermit);
  return yield* Effect.fail(admitted.failure);
});

/** How a test child starts: its prepared tree ID, and whether behind the gate. */
type TestChildStart = {
  readonly gated?: boolean;
  readonly preparedTreeId?: string;
};

const startTestChild = (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
  start: TestChildStart,
) =>
  Effect.try({
    catch: () =>
      makeNodeRuntimeError(
        "transport_failed",
        "The test managed process could not be started.",
      ),
    try: () => spawnTestChild(request, start.gated === true),
  }).pipe(
    Effect.map((child) => ({
      child,
      treeId:
        start.preparedTreeId ??
        (child.pid === undefined
          ? `unavailable-${String(context.processes.size + 1)}`
          : String(child.pid)),
    })),
  );

const trackSpawnedTestProcess = Effect.fn(
  "TestProcessResourceManager.trackSpawned",
)(function* (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
  start: TestChildStart = {},
) {
  const started = yield* startTestChild(context, request, start);
  if (started.child.stderr === null || started.child.stdout === null) {
    return yield* unavailableTestOutput(started.child);
  }
  const terminate = makeTestTermination(started.child, context.options);
  const process_ = makeManagedTestProcess({
    child: started.child,
    exit: observeTestExit(started.child),
    request,
    standardError: started.child.stderr,
    standardOutput: started.child.stdout,
    terminate,
    treeId: started.treeId,
  });
  context.processes.set(started.treeId, started.child);
  yield* Effect.addFinalizer(() =>
    releaseSpawnedTestProcess(context, started.treeId, terminate),
  );
  return process_;
});

const spawnManaged = Effect.fn("TestProcessResourceManager.spawn")(function* (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
) {
  const capacityPermit = yield* reserveTestCapacity(context);
  yield* Effect.addFinalizer(() =>
    releaseTestCapacity(context, capacityPermit),
  );
  const admitted = yield* requireAdmittedTestSpawn(
    context,
    capacityPermit,
    request,
  );
  return yield* trackSpawnedTestProcess(context, admitted);
});

const lifecycleAuthorization = (authorization: ProcessLaunchAuthorization) =>
  authorization.codex ?? authorization.piRpc;

const settlementForExit = (exit: ManagedProcessExit): "completed" | "failed" =>
  exit.state === "exited" && exit.code === 0 ? "completed" : "failed";

type TestAuthorizationLifecycle = NonNullable<
  ReturnType<typeof lifecycleAuthorization>
>;

type TestAuthorizedLaunch = {
  readonly context: TestSpawnContext;
  readonly lifecycle: TestAuthorizationLifecycle;
  readonly permit: TestCapacityPermit;
};

type TestAuthorizedProcess = TestAuthorizedLaunch & {
  readonly process_: ManagedOrdinaryProcess;
  readonly settled: Ref.Ref<boolean>;
};

const settleAuthorizedTestProcess = Effect.fn(
  "TestProcessResourceManager.settleAuthorized",
)(function* (
  launch: TestAuthorizedProcess,
  reason: "cleanup_unknown" | "completed" | "failed",
) {
  const claimed = yield* Ref.modify(launch.settled, (current) => [
    !current,
    true,
  ]);
  if (!claimed) return;
  const result = yield* Effect.result(launch.lifecycle.onTreeSettled(reason));
  if (result._tag === "Success") return;
  yield* fenceTestCapacity(launch.context, launch.permit);
  return yield* Effect.fail(result.failure);
});

const failAuthorizedPreparation = Effect.fn(
  "TestProcessResourceManager.failAuthorizedPreparation",
)(function* (
  launch: TestAuthorizedLaunch,
  settlement: Effect.Effect<void, NodeRuntimeError>,
  failure: NodeRuntimeError,
) {
  const settled = yield* Effect.result(settlement);
  if (settled._tag === "Failure") {
    yield* fenceTestCapacity(launch.context, launch.permit);
    return yield* Effect.fail(settled.failure);
  }
  yield* releaseTestCapacity(launch.context, launch.permit);
  return yield* Effect.fail(failure);
});

/** Records START; a vendor launch also records where its tree lives. */
const recordPreparedToStart = (
  lifecycle: TestAuthorizationLifecycle,
  treeId: string,
  containment?: ProcessTreeContainment,
) =>
  "vouchTarget" in lifecycle
    ? lifecycle.onPreparedToStart(treeId, containment)
    : lifecycle.onPreparedToStart(treeId);

const prepareAuthorizedTestLaunch = Effect.fn(
  "TestProcessResourceManager.prepareAuthorizedLaunch",
)(function* (
  launch: TestAuthorizedLaunch,
  treeId: string,
  containment?: ProcessTreeContainment,
) {
  const prepared = yield* Effect.result(
    recordPreparedToStart(launch.lifecycle, treeId, containment),
  );
  if (prepared._tag === "Failure") {
    return yield* failAuthorizedPreparation(
      launch,
      launch.lifecycle.onTreeSettled("failed"),
      prepared.failure,
    );
  }
});

const authorizedTestTermination = Effect.fn(
  "TestProcessResourceManager.authorizedTermination",
)(function* (launch: TestAuthorizedProcess) {
  const cleanup = yield* launch.process_.terminate;
  const exit = yield* launch.process_.exit;
  yield* settleAuthorizedTestProcess(
    launch,
    cleanup.state === "clean" ? settlementForExit(exit) : "cleanup_unknown",
  );
  return cleanup;
});

const wrapAuthorizedTestProcess = Effect.fn(
  "TestProcessResourceManager.wrapAuthorized",
)(function* (launch: TestAuthorizedLaunch, process_: ManagedOrdinaryProcess) {
  const authorized: TestAuthorizedProcess = {
    ...launch,
    process_,
    settled: yield* Ref.make(false),
  };
  const terminate = authorizedTestTermination(authorized);
  yield* Effect.addFinalizer(() => terminate.pipe(Effect.ignore));
  return { ...process_, terminate } satisfies ManagedOrdinaryProcess;
});

const nextAuthorizedTreeId = (context: TestSpawnContext): string => {
  context.nextAuthorizedTree += 1;
  return `test-authorized-tree-${String(context.nextAuthorizedTree)}`;
};

const requireAuthorizedAdmission = Effect.fn(
  "TestProcessResourceManager.requireAuthorizedAdmission",
)(function* (
  launch: TestAuthorizedLaunch,
  request: ProcessResourceLaunchRequest,
) {
  const admitted = yield* Effect.result(
    admitSpawnRequest(launch.context, request),
  );
  if (admitted._tag === "Success") return admitted.success;
  return yield* failAuthorizedPreparation(
    launch,
    launch.lifecycle.onLaunchFailed("failed"),
    admitted.failure,
  );
});

const spawnAuthorizedTestTree = Effect.fn(
  "TestProcessResourceManager.spawnAuthorizedTree",
)(function* (
  launch: TestAuthorizedLaunch,
  request: ProcessResourceLaunchRequest,
  options: {
    readonly gated: boolean;
    /** Settles the permit when the spawn fails. */
    readonly settlement: Effect.Effect<void, NodeRuntimeError>;
    readonly treeId: string;
  },
) {
  const launched = yield* Effect.result(
    trackSpawnedTestProcess(launch.context, request, {
      gated: options.gated,
      preparedTreeId: options.treeId,
    }),
  );
  if (launched._tag === "Success") return launched.success;
  return yield* failAuthorizedPreparation(
    launch,
    options.settlement,
    launched.failure,
  );
});

/**
 * Starts the gated shell, records START with its group, then opens the gate;
 * a refused START closes it, so the target never runs.
 */
const launchGatedTestProcess = Effect.fn(
  "TestProcessResourceManager.launchGated",
)(function* (
  launch: TestAuthorizedLaunch,
  request: ProcessResourceLaunchRequest,
  treeId: string,
) {
  const process_ = yield* spawnAuthorizedTestTree(launch, request, {
    gated: true,
    settlement: launch.lifecycle.onLaunchFailed("failed"),
    treeId,
  });
  const child = launch.context.processes.get(treeId);
  const containment =
    child?.pid === undefined
      ? undefined
      : yield* linuxProcessGroupContainment(child.pid);
  yield* prepareAuthorizedTestLaunch(launch, treeId, containment).pipe(
    Effect.onError(() => releaseLaunchGate(child, false)),
    Effect.andThen(releaseLaunchGate(child, true)),
    Effect.uninterruptible,
  );
  return process_;
});

const launchAuthorizedTestProcess = Effect.fn(
  "TestProcessResourceManager.launchAuthorized",
)(function* (
  launch: TestAuthorizedLaunch,
  request: ProcessResourceLaunchRequest,
) {
  const admitted = yield* requireAuthorizedAdmission(launch, request);
  const treeId = nextAuthorizedTreeId(launch.context);
  if (gatedTestLaunch)
    return yield* launchGatedTestProcess(launch, admitted, treeId);
  yield* prepareAuthorizedTestLaunch(launch, treeId);
  return yield* spawnAuthorizedTestTree(launch, admitted, {
    gated: false,
    settlement: launch.lifecycle.onTreeSettled("failed"),
    treeId,
  });
});

const requireAuthorizedLifecycle = Effect.fn(
  "TestProcessResourceManager.requireAuthorizedLifecycle",
)(function* (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
  authorization?: ProcessLaunchAuthorization,
) {
  const authorizeRequest = context.options?.authorizeRequest;
  if (authorizeRequest === undefined) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The cooperative test manager does not accept private authorization.",
      ),
    );
  }
  const accepted = yield* authorizeRequest(request, authorization);
  const lifecycle = lifecycleAuthorization(accepted);
  if (lifecycle !== undefined) return lifecycle;
  return yield* Effect.fail(
    makeNodeRuntimeError(
      "transport_failed",
      "The cooperative test authorization is invalid.",
    ),
  );
});

const spawnAuthorizedManaged = Effect.fn(
  "TestProcessResourceManager.authorizedSpawn",
)(function* (
  context: TestSpawnContext,
  request: ProcessResourceLaunchRequest,
  authorization?: ProcessLaunchAuthorization,
) {
  const lifecycle = yield* requireAuthorizedLifecycle(
    context,
    request,
    authorization,
  );
  const permit = yield* reserveTestCapacity(context);
  yield* Effect.addFinalizer(() => releaseTestCapacity(context, permit));
  const launch = { context, lifecycle, permit };
  const process_ = yield* launchAuthorizedTestProcess(launch, request);
  const wrapped = yield* wrapAuthorizedTestProcess(launch, process_);
  return wrapped;
});

const testManagerHealth = (context: TestSpawnContext) =>
  Effect.sync(() => {
    const capacity = context.options?.maximumActiveProcesses ?? 0;
    return projectProcessResourceManagerHealth({
      activeTrees: context.processes.size,
      admissionCapacity: capacity,
      admissionUsedTrees: context.processes.size,
      admissionWarningAvailableTrees:
        processResourcePolicy.admissionWarningAvailableTrees,
      capability: unavailableProcessResourceCapability,
      cleanupUnknownTrees: 0,
      fencedTrees: Ref.getUnsafe(context.fencedCapacity),
      observations: unsampledProcessResourceObservations(
        context.processes.size,
      ),
      trackedTrees: context.processes.size,
      watcherFibers: 0,
    });
  });

const makeTestManagerService = (
  context: TestSpawnContext,
): ProcessResourceManagerService => ({
  activeCount: Effect.sync(() => context.processes.size),
  health: testManagerHealth(context),
  ...(context.options?.authorizeRequest === undefined
    ? {}
    : {
        [processResourceManagerAuthorizedSpawn]: (
          request: ProcessResourceLaunchRequest,
          authorization?: ProcessLaunchAuthorization,
        ) => spawnAuthorizedManaged(context, request, authorization),
      }),
  refresh: Effect.void,
  spawn: (request) => spawnManaged(context, request),
});

export const makeTestProcessResourceManager = (
  options?: TestProcessResourceManagerOptions,
): TestProcessResourceManager => {
  const processes = new Map<string, ChildProcess>();
  const context: TestSpawnContext = {
    ...(options?.maximumActiveProcesses === undefined
      ? {}
      : { capacity: Semaphore.makeUnsafe(options.maximumActiveProcesses) }),
    fencedCapacity: Ref.makeUnsafe(0),
    nextAuthorizedTree: 0,
    options,
    processes,
  };
  return { manager: makeTestManagerService(context), processes };
};
