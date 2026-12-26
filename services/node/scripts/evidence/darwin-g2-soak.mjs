import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  access,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { join, resolve, sep } from "node:path";
import {
  argv,
  cpuUsage,
  execArgv,
  execPath,
  getActiveResourcesInfo,
  kill,
  memoryUsage,
  pid as managerPid,
  stdout,
  version,
  versions,
} from "node:process";
import { fileURLToPath, URL } from "node:url";

import { Clock, Effect } from "effect";

import { verifyReleaseManifest } from "../../../../scripts/lib/release/release-manifest-verifier.mjs";
import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
} from "../../dist/runtime/errors/errors.js";
import { ProcessResourceManager } from "../../dist/runtime/process/resource/manager/service.js";
import { PROCESS_HOST_PROTOCOL_VERSION } from "../../dist/runtime/process/resource/native-host/protocol/index.js";
import { makePosixNativeProcessHostBootstrap } from "../../dist/runtime/process/resource/native-host/unix/posix-bootstrap.js";
import { buildDarwinProcessHostFixture } from "../build-process-host.mjs";

import { makeDarwinG2SoakArtifactExpectation } from "./darwin-g2-soak-artifact.mjs";
import {
  beginDarwinG2SoakEvidenceAttempt,
  completeDarwinG2SoakEvidenceAttempt,
} from "./darwin-g2-soak-evidence.mjs";

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const manifestPath = resolve(
  packageDirectory,
  argv[2] ?? "dist/bin/maia-node.release.json",
);
const soakSeconds = Number.parseInt(argv[3] ?? "10", 10);
const treeCount = 100;
const warmupDurationMilliseconds = 2000;
const warmupTreeCount = 1;
const observationStabilizationMilliseconds = 2000;
const maximumWaitMilliseconds = 5000;
const pollInterval = "25 millis";
const memoryObservationIntervalSeconds = 60;
const maximumSamplingJitterMilliseconds = 250;
const requiredSemiSpaceArgument = "--max-semi-space-size=1";
const digestPattern = /^[0-9a-f]{64}$/u;
const maximumRuntimeModuleFiles = 256;

/**
 * @typedef {import("../../dist/runtime/errors/errors.js").NodeRuntimeError} NodeRuntimeError
 * @typedef {import("../../dist/runtime/process/resource/contract/contract.js").ManagedProcess} ManagedProcess
 * @typedef {import("../../dist/runtime/process/resource/contract/contract.js").ManagedProcessSamplingDiagnostics} ManagedProcessSamplingDiagnostics
 * @typedef {import("../../dist/runtime/process/resource/contract/contract.js").ProcessCleanupOutcome} ProcessCleanupOutcome
 * @typedef {import("../../dist/runtime/process/resource/contract/contract.js").ProcessResourceManagerService} ProcessResourceManagerService
 * @typedef {{
 *   helperCpuMilliseconds: Float64Array,
 *   helperCpuTreesObserved: number,
 *   helperFileDescriptorObservationCount: number,
 *   helperMaximumFileDescriptors: number,
 *   helperMaximumRssBytes: number,
 *   helperRssObservationCount: number,
 *   histogram: Uint32Array,
 *   lastObservedAt: (number | undefined)[],
 *   maximumSnapshotsPerTree: number,
 *   minimumSnapshotsPerTree: number,
 *   sampleCounts: Uint32Array,
 * }} SamplingAggregate
 * @typedef {{
 *   cpu: NodeJS.CpuUsage,
 *   checkpoints: readonly SoakCheckpoint[],
 *   helperCpuBaseline: readonly (number | undefined)[],
 *   sampling: SamplingAggregate,
 *   wallMilliseconds: number,
 * }} SoakObservation
 * @typedef {{ memory: NodeJS.MemoryUsage }} SoakCheckpoint
 * @typedef {{
 *   activeBeforeCleanup: number,
 *   arrayBuffersMonotonicGrowth: boolean,
 *   arrayBuffersDeltaBytes: number,
 *   cpuFractionOfOneCore: number,
 *   cpuSystemMicroseconds: number,
 *   cpuUserMicroseconds: number,
 *   externalDeltaBytes: number,
 *   externalMonotonicGrowth: boolean,
 *   helperCpuFractionOfOneCore: number,
 *   helperCpuTreesObserved: number,
 *   helperFileDescriptorObservationCount: number,
 *   helperMaximumFileDescriptors: number,
 *   helperMaximumRssBytes: number,
 *   helperRssObservationCount: number,
 *   heapTotalDeltaBytes: number,
 *   heapUsedDeltaBytes: number,
 *   heapUsedMonotonicGrowth: boolean,
 *   memoryObservationCount: number,
 *   memorySamplesSha256: string,
 *   minimumObservedSamplesPerTree: number,
 *   maximumSnapshotsPerTree: number,
 *   minimumSnapshotsPerTree: number,
 *   rssDeltaBytes: number,
 *   rssAfterCleanupDeltaBytes: number,
 *   rssEndDeltaBytes: number,
 *   rssMonotonicGrowth: boolean,
 *   rssStartDeltaBytes: number,
 *   samplingHistogramSha256: string,
 *   samplingObservationCount: number,
 *   samplingSampleCount: number,
 *   samplingP99Milliseconds: number,
 *   treeCount: number,
 *   wallMilliseconds: number,
 * }} SoakSummary
 * @typedef {{
 *   activeResourceTypesAfterCleanup: Readonly<Record<string, number>>,
 *   activeResourceTypesBeforeLaunch: Readonly<Record<string, number>>,
 *   cleanup: readonly ProcessCleanupOutcome[],
 *   pids: readonly number[],
 *   summary: SoakSummary,
 * }} SoakResult
 * @typedef {{
 *   baselineMemory: NodeJS.MemoryUsage,
 *   memoryAfterCleanup: NodeJS.MemoryUsage,
 *   observed: SoakObservation,
 *   treeTotal: number,
 * }} ObservationSummaryInput
 * @typedef {{ baseline: readonly (number | undefined)[], samples: SamplingAggregate, wallMilliseconds: number }} ResourceSampleInput
 */

if (platform() !== "darwin" || arch() !== "arm64") {
  throw new Error("The G2 soak requires a real darwin-arm64 host.");
}
if (
  !Number.isSafeInteger(soakSeconds) ||
  soakSeconds < 1 ||
  soakSeconds > 60 * 60
) {
  throw new TypeError("The G2 soak must run for 1 to 3600 seconds.");
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {string} path */
const workspacePath = (path) => {
  const resolved = resolve(repositoryRoot, path);
  if (!resolved.startsWith(`${repositoryRoot}${sep}`)) {
    throw new TypeError("The G2 soak artifact path leaves the repository.");
  }
  return resolved;
};

/** @param {string} path */
const sha256 = async (path) =>
  createHash("sha256")
    .update(await readFile(path))
    .digest("hex");

/** @param {string} root */
const sha256JavaScriptTree = async (root) => {
  const directoryEntries = await readdir(root, { recursive: true });
  const paths = directoryEntries
    .filter((path) => path.endsWith(".js"))
    .toSorted();
  if (paths.length === 0 || paths.length > maximumRuntimeModuleFiles) {
    throw new TypeError("The G2 runtime module tree exceeds its file bound.");
  }
  const entries = await Promise.all(
    paths.map(async (path) => ({
      bytes: await readFile(join(root, path)),
      path,
    })),
  );
  const digest = createHash("sha256");
  entries.forEach(({ bytes, path }) => {
    digest.update(path);
    digest.update("\0");
    digest.update(bytes);
    digest.update("\0");
  });
  return { fileCount: paths.length, sha256: digest.digest("hex") };
};

const manifestVerification = verifyReleaseManifest(
  manifestPath,
  repositoryRoot,
);
const manifest = /** @type {unknown} */ (
  JSON.parse(await readFile(manifestPath, "utf8"))
);
if (!isObject(manifest) || !Array.isArray(manifest.artifacts)) {
  throw new TypeError("The G2 soak release manifest is invalid.");
}
const helperEntry = manifest.artifacts.find(
  (entry) => isObject(entry) && entry.role === "native-helper",
);
const applicationEntry = manifest.artifacts.find(
  (entry) => isObject(entry) && entry.role === "application",
);
if (
  !isObject(helperEntry) ||
  !isObject(applicationEntry) ||
  typeof helperEntry.path !== "string" ||
  typeof helperEntry.sha256 !== "string" ||
  typeof helperEntry.bytes !== "number" ||
  typeof applicationEntry.path !== "string" ||
  typeof applicationEntry.sha256 !== "string" ||
  typeof applicationEntry.bytes !== "number" ||
  !digestPattern.test(helperEntry.sha256) ||
  !digestPattern.test(applicationEntry.sha256)
) {
  throw new TypeError("The G2 soak bound artifact identity is invalid.");
}
const helperPath = workspacePath(helperEntry.path);
const applicationPath = workspacePath(applicationEntry.path);
const buildMetadata = /** @type {unknown} */ (
  JSON.parse(await readFile(`${helperPath}.build.json`, "utf8"))
);
if (
  !isObject(buildMetadata) ||
  typeof buildMetadata.protocolVersion !== "number" ||
  !isObject(buildMetadata.source) ||
  typeof buildMetadata.source.revision !== "string"
) {
  throw new TypeError("The G2 soak build metadata is invalid.");
}

/** @type {import("../../dist/runtime/process/resource/native-host/artifact/artifact.js").NativeProcessHostArtifactExpectation} */
const artifact = makeDarwinG2SoakArtifactExpectation({
  applicationPath,
  buildProtocolVersion: buildMetadata.protocolVersion,
  helperPath,
  helperSha256: helperEntry.sha256,
  requiredProtocolVersion: PROCESS_HOST_PROTOCOL_VERSION,
});
const evidenceAttempt = await beginDarwinG2SoakEvidenceAttempt({
  applicationSha256: applicationEntry.sha256,
  attemptId: randomUUID(),
  authorityRoot: packageDirectory,
  directory: join(packageDirectory, "dist/evidence"),
  helperSha256: helperEntry.sha256,
  managerPid,
  soakSeconds,
  sourceRevision: buildMetadata.source.revision,
  startedAt: new Date().toISOString(),
});

/** @param {string} path @param {readonly string[]} arguments_ */
const systemValue = (path, arguments_) =>
  execFileSync(path, arguments_, {
    encoding: "utf8",
    maxBuffer: 16 * 1024,
  }).trim();

const fixtureRoot = await mkdtemp(join(tmpdir(), "maia-darwin-g2-soak-"));
const fixtureTargetPath = join(fixtureRoot, "maia-vouched-target");
const fixtureTarget = await buildDarwinProcessHostFixture(fixtureTargetPath);
/** @type {import("../../dist/runtime/process/resource/launch/darwin-vouch-policy.js").DarwinVouchedTargetExpectation} */
const target = {
  adapter: "git",
  adapterVersion: "g2-soak-v1",
  executablePath: fixtureTarget.path,
  ownerKinds: ["git-inspection"],
  sandboxPolicyRevision: "adr-009-g2-evidence-v1",
  sha256: fixtureTarget.sha256,
  vouchPolicyRevision: "adr-009-g2-v1",
};

/**
 * @param {string} pidFile
 * @returns {import("../../dist/runtime/process/resource/contract/contract.js").ProcessResourceLaunchRequest}
 */
const request = (pidFile) => ({
  arguments_: ["tree", pidFile],
  environment: {},
  executable: fixtureTarget.path,
  limits: {
    maximumCpuTimeMilliseconds: 60_000,
    maximumMemoryBytes: 512 * 1024 * 1024,
    maximumProcessCount: 8,
    maximumWallTimeMilliseconds: (soakSeconds + 180) * 1000,
  },
  owner: { commandId: "command_darwin_g2_soak", kind: "git-inspection" },
  standardInput: "pipe",
  streamLimits: {
    maximumDataChunkBytes: 16 * 1024,
    maximumPendingInputBytes: 64 * 1024,
    maximumPendingOutputBytes: 256 * 1024,
  },
  workingDirectory: fixtureRoot,
});

/** @param {string} path */
const fileExists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

/** @param {number} pid */
const pidExists = (pid) => {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return isObject(error) && error.code !== "ESRCH";
  }
};

const waitFor = Effect.fn("DarwinG2Soak.waitFor")(
  /** @param {() => boolean | Promise<boolean>} predicate */
  function* (predicate) {
    const deadline = (yield* Clock.currentTimeMillis) + maximumWaitMilliseconds;
    /** @returns {import("effect").Effect.Effect<void, NodeRuntimeError>} */
    const poll = () =>
      Effect.gen(function* () {
        if (yield* Effect.promise(() => Promise.resolve(predicate()))) return;
        if ((yield* Clock.currentTimeMillis) >= deadline) {
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The G2 soak fixture missed its deadline.",
            ),
          );
        }
        yield* Effect.sleep(pollInterval);
        return yield* poll();
      });
    return yield* poll();
  },
);

const stopFixturePid = Effect.fn("DarwinG2Soak.stopFixturePid")(
  /** @param {number} pid */
  function* (pid) {
    if (!pidExists(pid)) return;
    kill(pid, "SIGTERM");
    const stopped = yield* Effect.result(waitFor(() => !pidExists(pid)));
    if (stopped._tag === "Failure" && pidExists(pid)) {
      kill(pid, "SIGKILL");
      yield* waitFor(() => !pidExists(pid));
    }
  },
);

/** @param {string} path */
const readPids = (path) =>
  Effect.tryPromise({
    catch: (cause) =>
      asNodeRuntimeError(
        cause,
        "internal_error",
        "The G2 soak PID fixture could not be read.",
      ),
    try: async () => {
      const content = await readFile(path, "utf8");
      return content
        .trim()
        .split("\n")
        .map((value) => Number.parseInt(value, 10));
    },
  });

const waitForInactive = Effect.fn("DarwinG2Soak.waitForInactive")(
  /** @param {ProcessResourceManagerService} manager */
  function* (manager) {
    const deadline = (yield* Clock.currentTimeMillis) + maximumWaitMilliseconds;
    /** @returns {import("effect").Effect.Effect<void, NodeRuntimeError>} */
    const poll = () =>
      Effect.gen(function* () {
        if ((yield* manager.activeCount) === 0) return;
        if ((yield* Clock.currentTimeMillis) >= deadline) {
          return yield* Effect.fail(
            makeNodeRuntimeError(
              "deadline_exceeded",
              "The G2 soak manager missed its cleanup deadline.",
            ),
          );
        }
        yield* Effect.sleep(pollInterval);
        return yield* poll();
      });
    return yield* poll();
  },
);

/** @param {unknown} metric */
const availableMetric = (metric) =>
  isObject(metric) &&
  metric.state === "available" &&
  typeof metric.value === "number"
    ? metric.value
    : undefined;

const makeSamplingAggregate = () => {
  const helperCpuMilliseconds = new Float64Array(treeCount);
  helperCpuMilliseconds.fill(Number.NaN);
  return {
    helperCpuMilliseconds,
    helperCpuTreesObserved: 0,
    helperFileDescriptorObservationCount: 0,
    helperMaximumFileDescriptors: 0,
    helperMaximumRssBytes: 0,
    helperRssObservationCount: 0,
    histogram: new Uint32Array(maximumSamplingJitterMilliseconds + 2),
    lastObservedAt: Array.from({ length: treeCount }),
    maximumSnapshotsPerTree: 0,
    minimumSnapshotsPerTree: 0,
    sampleCounts: new Uint32Array(treeCount),
  };
};

/** @param {SamplingAggregate} sampling @param {number} treeIndex @param {number} observedAt */
const recordObservedAt = (sampling, treeIndex, observedAt) => {
  const previous = sampling.lastObservedAt[treeIndex];
  if (observedAt <= (previous ?? 0)) return;
  if (previous !== undefined) {
    const jitter = Math.abs(observedAt - previous - 1000);
    const bucket = Math.min(jitter, maximumSamplingJitterMilliseconds + 1);
    sampling.histogram[bucket] = (sampling.histogram[bucket] ?? 0) + 1;
  }
  sampling.lastObservedAt[treeIndex] = observedAt;
};

/** @param {SamplingAggregate} sampling @param {ManagedProcessSamplingDiagnostics} diagnostic @param {number} treeIndex */
const recordDiagnosticMetrics = (sampling, diagnostic, treeIndex) => {
  const cpu = availableMetric(diagnostic.host.cpuTimeMilliseconds);
  if (cpu !== undefined) {
    if (Number.isNaN(sampling.helperCpuMilliseconds[treeIndex])) {
      sampling.helperCpuTreesObserved += 1;
    }
    sampling.helperCpuMilliseconds[treeIndex] = cpu;
  }
  const descriptors = availableMetric(diagnostic.host.fileDescriptorCount);
  if (descriptors !== undefined) {
    sampling.helperFileDescriptorObservationCount += 1;
    sampling.helperMaximumFileDescriptors = Math.max(
      sampling.helperMaximumFileDescriptors,
      descriptors,
    );
  }
  const peakRss = availableMetric(diagnostic.host.observedPeakRssBytes);
  if (peakRss !== undefined) {
    sampling.helperRssObservationCount += 1;
    sampling.helperMaximumRssBytes = Math.max(
      sampling.helperMaximumRssBytes,
      peakRss,
    );
  }
};

/** @param {SamplingAggregate} sampling @param {ManagedProcessSamplingDiagnostics} diagnostic @param {number} treeIndex */
const recordDiagnostic = (sampling, diagnostic, treeIndex) => {
  diagnostic.observedAtMilliseconds.forEach((observedAt) => {
    recordObservedAt(sampling, treeIndex, observedAt);
  });
  sampling.sampleCounts[treeIndex] = diagnostic.sampleCount;
  recordDiagnosticMetrics(sampling, diagnostic, treeIndex);
};

/** @param {SamplingAggregate} sampling @param {readonly ManagedProcessSamplingDiagnostics[]} diagnostics */
const recordDiagnostics = (sampling, diagnostics) => {
  const retainedCounts = diagnostics.map(
    ({ retainedSampleCount }) => retainedSampleCount,
  );
  sampling.minimumSnapshotsPerTree = Math.min(...retainedCounts);
  sampling.maximumSnapshotsPerTree = Math.max(...retainedCounts);
  diagnostics.forEach((diagnostic, index) => {
    recordDiagnostic(sampling, diagnostic, index);
  });
};

/** @param {Uint32Array} histogram */
const histogramP99 = (histogram) => {
  const total = histogram.reduce((sum, count) => sum + count, 0);
  if (total === 0) return Number.POSITIVE_INFINITY;
  const target = Math.ceil(total * 0.99);
  let cumulative = 0;
  const bucket = histogram.findIndex((count) => {
    cumulative += count;
    return cumulative >= target;
  });
  return bucket > maximumSamplingJitterMilliseconds
    ? Number.POSITIVE_INFINITY
    : bucket;
};

/**
 * @param {readonly (number | undefined)[]} baseline
 * @param {Float64Array} finalCpuMilliseconds
 */
const helperCpuDelta = (baseline, finalCpuMilliseconds) =>
  finalCpuMilliseconds.reduce((total, final, index) => {
    const initial = baseline[index];
    return (
      total +
      (initial === undefined || Number.isNaN(final)
        ? 0
        : Math.max(0, final - initial))
    );
  }, 0);

const launchTrees = Effect.fn("DarwinG2Soak.launchTrees")(
  /** @param {ProcessResourceManagerService} manager */
  function* (manager) {
    const activeResourceTypesBeforeLaunch = activeResourceTypeCounts();
    const baselineMemory = memoryUsage();
    const processes = yield* Effect.forEach(
      pidFiles,
      (pidFile) => manager.spawn(request(pidFile)),
      { concurrency: 8 },
    );
    yield* Effect.forEach(
      pidFiles,
      (pidFile) => waitFor(() => fileExists(pidFile)),
      { concurrency: 16, discard: true },
    );
    const pidGroups = yield* Effect.forEach(pidFiles, readPids, {
      concurrency: 16,
    });
    return {
      activeResourceTypesBeforeLaunch,
      baselineMemory,
      pids: pidGroups.flat(),
      processes,
    };
  },
);

const observationIntervals = Array.from(
  { length: Math.ceil(soakSeconds / memoryObservationIntervalSeconds) },
  (_, index) =>
    Math.min(
      memoryObservationIntervalSeconds,
      soakSeconds - index * memoryObservationIntervalSeconds,
    ) * 1000,
);

const captureDiagnostics = Effect.fnUntraced(
  /** @param {readonly ManagedProcess[]} processes */
  function* (processes) {
    return yield* Effect.forEach(
      processes,
      (process_) => process_.samplingDiagnostics,
      { concurrency: 16 },
    );
  },
);

const captureCheckpoint = Effect.fnUntraced(
  /** @param {readonly ManagedProcess[]} processes @param {SamplingAggregate} sampling */
  function* (processes, sampling) {
    const memory = memoryUsage();
    const diagnostics = yield* captureDiagnostics(processes);
    recordDiagnostics(sampling, diagnostics);
    return { memory };
  },
);

const observeTrees = Effect.fn("DarwinG2Soak.observeTrees")(
  /** @param {readonly ManagedProcess[]} processes */
  function* (processes) {
    yield* Effect.sleep(observationStabilizationMilliseconds);
    const sampling = makeSamplingAggregate();
    const initialCheckpoint = yield* captureCheckpoint(processes, sampling);
    const helperCpuBaseline = Array.from(
      sampling.helperCpuMilliseconds,
      (value) => (Number.isNaN(value) ? undefined : value),
    );
    const cpuStarted = cpuUsage();
    const wallStarted = yield* Clock.currentTimeMillis;
    const checkpoints = yield* Effect.forEach(
      observationIntervals,
      (duration) =>
        Effect.sleep(duration).pipe(
          Effect.andThen(captureCheckpoint(processes, sampling)),
        ),
      { concurrency: 1 },
    );
    const wallMilliseconds = (yield* Clock.currentTimeMillis) - wallStarted;
    const cpu = cpuUsage(cpuStarted);
    return {
      checkpoints: [initialCheckpoint, ...checkpoints],
      cpu,
      helperCpuBaseline,
      sampling,
      wallMilliseconds,
    };
  },
);

const terminateSoakProcess = Effect.fnUntraced(
  /** @param {ManagedProcess} process_ */
  function* (process_) {
    if (process_.control !== "process") {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The G2 soak received an interactive process authority.",
        ),
      );
    }
    return yield* process_.terminate;
  },
);

const terminateTrees = Effect.fn("DarwinG2Soak.terminateTrees")(
  /**
   * @param {ProcessResourceManagerService} manager
   * @param {readonly ManagedProcess[]} processes
   * @param {readonly number[]} pids
   */
  function* (manager, processes, pids) {
    const activeBeforeCleanup = yield* manager.activeCount;
    const cleanup = yield* Effect.forEach(processes, terminateSoakProcess, {
      concurrency: 16,
    });
    yield* waitForInactive(manager);
    yield* waitFor(() => pids.every((pid) => !pidExists(pid)));
    yield* Effect.sleep("250 millis");
    return {
      activeBeforeCleanup,
      activeResourceTypesAfterCleanup: activeResourceTypeCounts(),
      cleanup,
      memoryAfterCleanup: memoryUsage(),
    };
  },
);

const warmUpManager = Effect.fn("DarwinG2Soak.warmUpManager")(
  /** @param {ProcessResourceManagerService} manager */
  function* (manager) {
    const pidFile = join(fixtureRoot, "warmup-tree.pids");
    const process_ = yield* manager.spawn(request(pidFile));
    yield* waitFor(() => fileExists(pidFile));
    const pids = yield* readPids(pidFile);
    yield* Effect.sleep(warmupDurationMilliseconds);
    const terminated = yield* terminateTrees(manager, [process_], pids);
    if (
      terminated.cleanup[0]?.state !== "clean" ||
      terminated.activeBeforeCleanup !== 1
    ) {
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "transport_failed",
          "The G2 real-tree warm-up did not cleanly settle.",
        ),
      );
    }
    yield* Effect.sleep("250 millis");
  },
);

/** @param {readonly SoakCheckpoint[]} checkpoints @param {keyof NodeJS.MemoryUsage} field */
const maximumMemory = (checkpoints, field) =>
  Math.max(...checkpoints.map(({ memory }) => memory[field]));

/** @param {readonly number[]} values */
const isMonotonicGrowth = (values) =>
  values.length >= 3 &&
  (values.at(-1) ?? 0) > (values[0] ?? 0) &&
  values.slice(1).every((value, index) => value >= (values[index] ?? 0));

/** @returns {Readonly<Record<string, number>>} */
const activeResourceTypeCounts = () => {
  const counts = getActiveResourcesInfo().reduce(
    /** @param {Record<string, number>} accumulator */
    (accumulator, type) => ({
      ...accumulator,
      [type]: (accumulator[type] ?? 0) + 1,
    }),
    {},
  );
  return Object.fromEntries(
    Object.entries(counts).sort(([left], [right]) => left.localeCompare(right)),
  );
};

/**
 * @param {readonly SoakCheckpoint[]} checkpoints
 * @param {NodeJS.MemoryUsage} baseline
 * @param {NodeJS.MemoryUsage} afterCleanup
 */
const memorySummary = (checkpoints, baseline, afterCleanup) => {
  const start = checkpoints[0]?.memory ?? baseline;
  const end = checkpoints.at(-1)?.memory ?? baseline;
  /** @param {keyof NodeJS.MemoryUsage} field */
  const values = (field) => checkpoints.map(({ memory }) => memory[field]);
  /** @param {keyof NodeJS.MemoryUsage} field */
  const delta = (field) =>
    Math.max(0, maximumMemory(checkpoints, field) - baseline[field]);
  return {
    arrayBuffersDeltaBytes: delta("arrayBuffers"),
    arrayBuffersMonotonicGrowth: isMonotonicGrowth(values("arrayBuffers")),
    externalDeltaBytes: delta("external"),
    externalMonotonicGrowth: isMonotonicGrowth(values("external")),
    heapTotalDeltaBytes: delta("heapTotal"),
    heapUsedDeltaBytes: delta("heapUsed"),
    heapUsedMonotonicGrowth: isMonotonicGrowth(values("heapUsed")),
    memoryObservationCount: checkpoints.length,
    memorySamplesSha256: createHash("sha256")
      .update(JSON.stringify(checkpoints.map(({ memory }) => memory)))
      .digest("hex"),
    rssAfterCleanupDeltaBytes: Math.max(0, afterCleanup.rss - baseline.rss),
    rssDeltaBytes: delta("rss"),
    rssEndDeltaBytes: Math.max(0, end.rss - baseline.rss),
    rssMonotonicGrowth: isMonotonicGrowth(values("rss")),
    rssStartDeltaBytes: Math.max(0, start.rss - baseline.rss),
  };
};

/** @param {SamplingAggregate} samples */
const samplingSummary = (samples) => ({
  minimumObservedSamplesPerTree: Math.min(...samples.sampleCounts),
  samplingHistogramSha256: createHash("sha256")
    .update(Buffer.from(samples.histogram.buffer))
    .digest("hex"),
  samplingObservationCount: samples.histogram.reduce(
    (sum, count) => sum + count,
    0,
  ),
  samplingP99Milliseconds: histogramP99(samples.histogram),
  samplingSampleCount: samples.sampleCounts.reduce(
    (sum, sampleCount) => sum + sampleCount,
    0,
  ),
});

/** @param {ResourceSampleInput} input */
const resourceSampleSummary = (input) => {
  const { baseline, samples, wallMilliseconds } = input;
  return {
    helperCpuFractionOfOneCore:
      helperCpuDelta(baseline, samples.helperCpuMilliseconds) /
      wallMilliseconds,
    helperCpuTreesObserved: samples.helperCpuTreesObserved,
    helperFileDescriptorObservationCount:
      samples.helperFileDescriptorObservationCount,
    helperMaximumFileDescriptors: samples.helperMaximumFileDescriptors,
    helperMaximumRssBytes: samples.helperMaximumRssBytes,
    helperRssObservationCount: samples.helperRssObservationCount,
    maximumSnapshotsPerTree: samples.maximumSnapshotsPerTree,
    minimumSnapshotsPerTree: samples.minimumSnapshotsPerTree,
    ...samplingSummary(samples),
  };
};

/**
 * @param {ObservationSummaryInput} input
 * @returns {Omit<SoakSummary, "activeBeforeCleanup">}
 */
const observationSummary = (input) => {
  const { baselineMemory, memoryAfterCleanup, observed, treeTotal } = input;
  const { checkpoints, cpu, helperCpuBaseline, sampling, wallMilliseconds } =
    observed;
  return {
    ...memorySummary(checkpoints, baselineMemory, memoryAfterCleanup),
    cpuFractionOfOneCore: (cpu.user + cpu.system) / (wallMilliseconds * 1000),
    cpuSystemMicroseconds: cpu.system,
    cpuUserMicroseconds: cpu.user,
    ...resourceSampleSummary({
      baseline: helperCpuBaseline,
      samples: sampling,
      wallMilliseconds,
    }),
    treeCount: treeTotal,
    wallMilliseconds,
  };
};

const runSoak = Effect.fn("DarwinG2Soak.run")(
  /** @param {ProcessResourceManagerService} manager */
  function* (manager) {
    yield* warmUpManager(manager);
    const launched = yield* launchTrees(manager);
    const observed = yield* observeTrees(launched.processes);
    const terminated = yield* terminateTrees(
      manager,
      launched.processes,
      launched.pids,
    );
    return {
      activeResourceTypesAfterCleanup:
        terminated.activeResourceTypesAfterCleanup,
      activeResourceTypesBeforeLaunch: launched.activeResourceTypesBeforeLaunch,
      cleanup: terminated.cleanup,
      pids: launched.pids,
      summary: {
        activeBeforeCleanup: terminated.activeBeforeCleanup,
        ...observationSummary({
          baselineMemory: launched.baselineMemory,
          memoryAfterCleanup: terminated.memoryAfterCleanup,
          observed,
          treeTotal: launched.processes.length,
        }),
      },
    };
  },
);

/** @param {SoakResult} result */
const qualifyResourceGates = (result) => {
  assert.equal(version, "v24.24.0");
  assert.ok(execArgv.includes(requiredSemiSpaceArgument));
  assert.equal(result.summary.treeCount, treeCount);
  assert.equal(result.summary.activeBeforeCleanup, treeCount);
  assert.equal(result.summary.helperCpuTreesObserved, treeCount);
  assert.ok(result.summary.helperFileDescriptorObservationCount >= treeCount);
  assert.ok(result.summary.helperRssObservationCount >= treeCount);
  assert.equal(
    result.summary.memoryObservationCount,
    observationIntervals.length + 1,
  );
  assert.ok(
    result.summary.minimumObservedSamplesPerTree >=
      Math.max(2, soakSeconds - 1),
  );
  assert.ok(result.summary.minimumSnapshotsPerTree >= Math.min(2, soakSeconds));
  assert.ok(result.summary.maximumSnapshotsPerTree <= 60);
  assert.ok(result.summary.samplingP99Milliseconds <= 250);
  assert.ok(result.summary.cpuFractionOfOneCore <= 0.005);
  assert.ok(result.summary.rssDeltaBytes <= 10 * 1024 * 1024);
  assert.match(result.summary.samplingHistogramSha256, /^[0-9a-f]{64}$/u);
};

/** @param {SoakResult} result */
const qualifyCleanupGates = (result) => {
  assert.deepEqual(
    result.activeResourceTypesAfterCleanup,
    result.activeResourceTypesBeforeLaunch,
  );
  assert.ok(
    result.cleanup.every(
      (cleanup) =>
        cleanup.state === "clean" &&
        cleanup.proof === "cooperative_group_complete",
    ),
  );
  assert.equal(result.pids.length, treeCount * 3);
  assert.ok(result.pids.every((pid) => !pidExists(pid)));
  assert.ok(pidExists(sentinelPid));
};

/** @param {SoakResult} result */
const qualifyGrowthGates = (result) => {
  if (soakSeconds === 60 * 60) {
    assert.equal(result.summary.arrayBuffersMonotonicGrowth, false);
    assert.equal(result.summary.externalMonotonicGrowth, false);
    assert.equal(result.summary.heapUsedMonotonicGrowth, false);
    assert.equal(result.summary.rssMonotonicGrowth, false);
  }
};

/** @param {SoakResult} result */
const qualify = (result) => {
  qualifyResourceGates(result);
  qualifyCleanupGates(result);
  qualifyGrowthGates(result);
};

const managerLayer = ProcessResourceManager.configuredNativeLayer({
  artifact,
  bootstrap: makePosixNativeProcessHostBootstrap({ targets: [target] }),
});
const pidFiles = Array.from({ length: treeCount }, (_, index) =>
  join(fixtureRoot, `tree-${String(index)}.pids`),
);
const sentinel = spawn("/bin/sleep", [String(soakSeconds + 180)], {
  stdio: "ignore",
});
if (sentinel.pid === undefined) throw new Error("The sentinel did not start.");
const sentinelPid = sentinel.pid;

try {
  const result = await Effect.runPromise(
    Effect.scoped(ProcessResourceManager.use(runSoak)).pipe(
      Effect.provide(managerLayer),
    ),
  );
  const nodeExecutablePath = await realpath(execPath);
  const nodeExecutableMetadata = await stat(nodeExecutablePath);
  const runtimeModules = await sha256JavaScriptTree(
    join(packageDirectory, "dist/runtime/process/resource"),
  );
  const evidence = {
    artifact: {
      applicationBytes: applicationEntry.bytes,
      applicationPath,
      applicationSha256: applicationEntry.sha256,
      helperBytes: helperEntry.bytes,
      helperPath,
      helperSha256: await sha256(helperPath),
      managerErrorsModuleSha256: await sha256(
        join(packageDirectory, "dist/runtime/errors/errors.js"),
      ),
      managerRuntimeModules: runtimeModules,
      soakRunnerSha256: await sha256(fileURLToPath(import.meta.url)),
    },
    attempt: evidenceAttempt.marker,
    cleanup: {
      activeResourceTypesAfterCleanup: result.activeResourceTypesAfterCleanup,
      activeResourceTypesBeforeLaunch: result.activeResourceTypesBeforeLaunch,
      outcomeCounts: result.cleanup.reduce(
        /** @param {Record<string, number>} counts */
        (counts, outcome) => ({
          ...counts,
          [outcome.state]: (counts[outcome.state] ?? 0) + 1,
        }),
        {},
      ),
      pidCount: result.pids.length,
      pidSetSha256: createHash("sha256")
        .update(JSON.stringify(result.pids))
        .digest("hex"),
      sentinelPreserved: pidExists(sentinelPid),
    },
    manifest: manifestVerification,
    phase: "measured",
    referenceHost: {
      architecture: arch(),
      cpuModel: cpus()[0]?.model ?? "unavailable",
      logicalCpuCount: cpus().length,
      machineModel: systemValue("/usr/sbin/sysctl", ["-n", "hw.model"]),
      memoryBytes: totalmem(),
      osBuildVersion: systemValue("/usr/bin/sw_vers", ["-buildVersion"]),
      osProductVersion: systemValue("/usr/bin/sw_vers", ["-productVersion"]),
      osRelease: release(),
      platform: platform(),
      referenceClass: "apple-silicon-darwin-arm64/v1",
    },
    runtime: {
      execArgv,
      node: version,
      nodeExecutableBytes: nodeExecutableMetadata.size,
      nodeExecutablePath,
      nodeExecutableSha256: await sha256(nodeExecutablePath),
      requiredSemiSpaceArgument,
      v8: versions.v8,
    },
    schemaVersion: "maia.darwin-g2-soak/v1",
    sourceRevision: buildMetadata.source.revision,
    summary: result.summary,
    warmup: {
      durationMilliseconds: warmupDurationMilliseconds,
      treeCount: warmupTreeCount,
    },
  };
  stdout.write(`${JSON.stringify(evidence)}\n`);
  qualify(result);
  const passedEvidence = {
    ...evidence,
    phase: soakSeconds === 60 * 60 ? "qualified" : "diagnostic_passed",
  };
  const retainedEvidence = await completeDarwinG2SoakEvidenceAttempt({
    attempt: evidenceAttempt,
    evidence: passedEvidence,
  });
  stdout.write(
    `${JSON.stringify({
      ...retainedEvidence,
      retainedEvidencePath: evidenceAttempt.evidencePath,
    })}\n`,
  );
} finally {
  await Effect.runPromise(stopFixturePid(sentinelPid));
  await rm(fixtureRoot, { force: true, recursive: true });
}
