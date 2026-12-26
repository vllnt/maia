import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus, freemem, loadavg, release, totalmem } from "node:os";
import { dirname } from "node:path";

import * as Predicate from "effect/Predicate";

const startupEvidenceSchemaVersion = "maia.benchmark/node-startup-v5";
const startupEvidenceRerunPolicy = Object.freeze({
  hardGateFailureRemainsFailure: true,
  referenceRequiresObservedHostLoad: true,
  retryDoesNotReclassifyPriorFailure: true,
});

const observeStartupLoadAverage = () => {
  const averages = loadavg();
  const one = averages[0];
  const five = averages[1];
  const fifteen = averages[2];
  if (
    (process.platform !== "darwin" && process.platform !== "linux") ||
    typeof one !== "number" ||
    typeof five !== "number" ||
    typeof fifteen !== "number" ||
    !Number.isFinite(one) ||
    !Number.isFinite(five) ||
    !Number.isFinite(fifteen)
  ) {
    return {
      reason: "platform_unsupported" as const,
      status: "unavailable" as const,
    };
  }
  return { fifteen, five, one, status: "observed" as const };
};

export const AUTHENTICATED_READINESS_P95_BUDGET_MS = 200;
export const BOOTSTRAP_P95_BUDGET_MS = 250;
/** The CLI standalone ceiling of apps/cli/src/bin/maia.test.ts (D-065). */
export const CLI_BUNDLE_MAX_BYTES = 328 * 1024;
export const CLI_STATUS_OUTPUT_MAX_BYTES = 2048;
export const CLI_STATUS_P95_BUDGET_MS = 150;
/**
 * The Node bundle measured 3,037,358 bytes on 2 October 2026 (Effect 4.0.0,
 * D-065); the ceiling leaves about 10% headroom. Raised from 3,264 KiB for
 * S11: session discovery (its scope, the Agent SDK's session readers and
 * Effect's Node file system) adds about 108 KB; after S18 and S5 the bundle
 * measures 3,421,116 bytes, above that ceiling; 3,392 KiB leaves about 51 KiB.
 * scripts/latency/startup-budget.mjs enforces the same value.
 */
export const NODE_BUNDLE_MAX_BYTES = 3392 * 1024;
export const SDK_STATUS_P95_BUDGET_MS = 150;
export const STARTUP_PHASES = [
  "profile_paths",
  "profile_lock",
  "database_runtime",
  "observability",
  "database",
  "local_credential",
  "local_server",
  "readiness_publish",
] as const;

export type StartupPhase = (typeof STARTUP_PHASES)[number];

export const summarizeSamples = (values: readonly number[]) => {
  const ordered = values.toSorted((left, right) => left - right);
  const percentile = (fraction: number): number => {
    const value = ordered[Math.ceil(ordered.length * fraction) - 1];
    if (value === undefined) throw new Error("The sample is empty.");
    return value;
  };
  return {
    maxMs: percentile(1),
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    samplesMs: values,
  };
};

type SampleSummary = ReturnType<typeof summarizeSamples>;

type StartupBenchmarkEvidence = {
  readonly authenticatedReadiness: SampleSummary;
  readonly bootstrap: SampleSummary;
  readonly cliStatus: SampleSummary;
  readonly cliStatusOutputBytes: readonly number[];
  readonly sdkStatus: SampleSummary;
  readonly startupPhases: readonly {
    readonly phase: StartupPhase;
    readonly summary: SampleSummary;
  }[];
};

export const formatSampleSummary = (summary: SampleSummary) => ({
  maxMs: Number(summary.maxMs.toFixed(2)),
  p50Ms: Number(summary.p50Ms.toFixed(2)),
  p95Ms: Number(summary.p95Ms.toFixed(2)),
  samplesMs: summary.samplesMs.map((value) => Number(value.toFixed(2))),
});

const readStartupPhaseEntries = (
  records: readonly Record<string, unknown>[],
): readonly unknown[] => {
  const startupRecord = records.find((record) => {
    const message = record.message;
    return (
      record.recordType === "log" &&
      Array.isArray(message) &&
      message[0] === "maia.node.startup_phases"
    );
  });
  if (startupRecord === undefined || !Array.isArray(startupRecord.message)) {
    throw new Error("The startup phase telemetry record is missing.");
  }
  const details = startupRecord.message[1];
  if (
    !Predicate.isObject(details) ||
    details.outcome !== "ready" ||
    typeof details.totalMilliseconds !== "number" ||
    !Number.isFinite(details.totalMilliseconds) ||
    details.totalMilliseconds < 0 ||
    !Array.isArray(details.phaseDurationsMs)
  ) {
    throw new Error("The startup phase telemetry record is invalid.");
  }
  return details.phaseDurationsMs;
};

const parseStartupPhaseEntry = (
  entry: unknown,
): readonly [StartupPhase, number] => {
  if (
    !Predicate.isObject(entry) ||
    typeof entry.phase !== "string" ||
    !STARTUP_PHASES.includes(entry.phase as StartupPhase) ||
    typeof entry.milliseconds !== "number" ||
    !Number.isFinite(entry.milliseconds) ||
    entry.milliseconds < 0
  ) {
    throw new Error("A startup phase telemetry entry is invalid.");
  }
  return [entry.phase as StartupPhase, entry.milliseconds];
};

export const parseStartupPhaseDurations = (
  records: readonly Record<string, unknown>[],
): ReadonlyMap<StartupPhase, number> => {
  const durations = new Map<StartupPhase, number>();
  readStartupPhaseEntries(records).forEach((entry) => {
    const [phase, milliseconds] = parseStartupPhaseEntry(entry);
    if (durations.has(phase)) {
      throw new Error("A startup phase telemetry entry is duplicated.");
    }
    durations.set(phase, milliseconds);
  });
  if (durations.size !== STARTUP_PHASES.length) {
    throw new Error("The startup phase telemetry record is incomplete.");
  }
  return durations;
};

export const readStartupPhaseDurations = async (
  path: string,
): Promise<ReadonlyMap<StartupPhase, number>> => {
  const content = await readFile(path, "utf8");
  const records = content
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return parseStartupPhaseDurations(records);
};

type BenchmarkIdentity = {
  readonly artifactName: string;
  readonly cliBundleBytes: number;
  readonly cliBundleSha256: string;
  readonly nodeBundleBytes: number;
  readonly nodeBundleSha256: string;
  readonly path: string;
  readonly referenceClass: string;
  readonly revision: string;
  readonly runAttempt: number;
  readonly runnerImage: string;
  readonly runnerImageVersion: string;
  readonly runUrl: string;
};

const readPositiveIntegerEnvironment = (name: string): number => {
  const value = Number(process.env[name]);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error("The startup benchmark evidence identity is invalid.");
  }
  return value;
};

const readNonNegativeIntegerEnvironment = (name: string): number => {
  const value = Number(process.env[name]);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("The startup benchmark evidence identity is invalid.");
  }
  return value;
};

const readDigestEnvironment = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error("The startup benchmark evidence identity is invalid.");
  }
  return value;
};

const readTextEnvironment = (name: string, maximumLength: number): string => {
  const value = process.env[name];
  if (
    value === undefined ||
    value.length === 0 ||
    value.length > maximumLength
  ) {
    throw new Error("The startup benchmark evidence identity is invalid.");
  }
  return value;
};

const readBenchmarkIdentity = (): BenchmarkIdentity => {
  return {
    artifactName: readTextEnvironment(
      "MAIA_NODE_PERFORMANCE_ARTIFACT_NAME",
      128,
    ),
    cliBundleBytes: readPositiveIntegerEnvironment("MAIA_CLI_BUNDLE_BYTES"),
    cliBundleSha256: readDigestEnvironment("MAIA_CLI_BUNDLE_SHA256"),
    nodeBundleBytes: readPositiveIntegerEnvironment("MAIA_NODE_BUNDLE_BYTES"),
    nodeBundleSha256: readDigestEnvironment("MAIA_NODE_BUNDLE_SHA256"),
    path: readTextEnvironment("MAIA_NODE_STARTUP_ARTIFACT_PATH", 4096),
    referenceClass: readTextEnvironment(
      "MAIA_NODE_PERFORMANCE_REFERENCE_CLASS",
      64,
    ),
    revision: readTextEnvironment("MAIA_NODE_SOURCE_REVISION", 64),
    runAttempt: readNonNegativeIntegerEnvironment(
      "MAIA_NODE_PERFORMANCE_RUN_ATTEMPT",
    ),
    runnerImage: readTextEnvironment("MAIA_NODE_PERFORMANCE_RUNNER_IMAGE", 64),
    runnerImageVersion: readTextEnvironment(
      "MAIA_NODE_PERFORMANCE_RUNNER_IMAGE_VERSION",
      64,
    ),
    runUrl: readTextEnvironment("MAIA_NODE_PERFORMANCE_RUN_URL", 2048),
  };
};

const benchmarkArtifacts = (identity: BenchmarkIdentity) => ({
  cli: {
    bytes: identity.cliBundleBytes,
    sha256: identity.cliBundleSha256,
  },
  node: {
    bytes: identity.nodeBundleBytes,
    sha256: identity.nodeBundleSha256,
  },
});

const benchmarkBudgets = () => ({
  bytes: {
    cliBundleMax: CLI_BUNDLE_MAX_BYTES,
    cliStatusOutputMax: CLI_STATUS_OUTPUT_MAX_BYTES,
    nodeBundleMax: NODE_BUNDLE_MAX_BYTES,
  },
  milliseconds: {
    authenticatedReadinessP95: AUTHENTICATED_READINESS_P95_BUDGET_MS,
    bootstrapP95: BOOTSTRAP_P95_BUDGET_MS,
    cliStatusP95: CLI_STATUS_P95_BUDGET_MS,
    sdkStatusP95: SDK_STATUS_P95_BUDGET_MS,
  },
});

const benchmarkHost = () => {
  const processors = cpus();
  const processor = processors[0];
  if (processor === undefined || processor.model.trim() === "") {
    throw new Error("The startup benchmark host identity is invalid.");
  }
  return {
    architecture: process.arch,
    cpuCount: processors.length,
    cpuModel: processor.model,
    freeMemoryBytes: freemem(),
    loadAverage: observeStartupLoadAverage(),
    memoryBytes: totalmem(),
    node: process.version,
    osRelease: release(),
    platform: process.platform,
  };
};

export const startupBudgetVerdict = (evidence: StartupBenchmarkEvidence) => {
  const bootstrap =
    evidence.bootstrap.p95Ms <= BOOTSTRAP_P95_BUDGET_MS ? "pass" : "fail";
  const authenticatedReadiness =
    evidence.authenticatedReadiness.p95Ms <=
    AUTHENTICATED_READINESS_P95_BUDGET_MS
      ? "pass"
      : "fail";
  const cliStatus =
    evidence.cliStatus.p95Ms <= CLI_STATUS_P95_BUDGET_MS ? "pass" : "fail";
  const sdkStatus =
    evidence.sdkStatus.p95Ms <= SDK_STATUS_P95_BUDGET_MS ? "pass" : "fail";
  const overall =
    bootstrap === "pass" &&
    authenticatedReadiness === "pass" &&
    cliStatus === "pass" &&
    sdkStatus === "pass"
      ? "pass"
      : "fail";
  return {
    authenticatedReadiness,
    bootstrap,
    cliStatus,
    overall,
    sdkStatus,
  } as const;
};

const benchmarkReference = (identity: BenchmarkIdentity) => ({
  artifactName: identity.artifactName,
  class: identity.referenceClass,
  runAttempt: identity.runAttempt,
  runnerImage: identity.runnerImage,
  runnerImageVersion: identity.runnerImageVersion,
  runUrl: identity.runUrl,
});

const encodeBenchmarkEvidence = (
  evidence: StartupBenchmarkEvidence,
  identity: BenchmarkIdentity,
): string =>
  `${JSON.stringify({
    artifacts: benchmarkArtifacts(identity),
    budgetsBytes: benchmarkBudgets().bytes,
    budgetsMs: benchmarkBudgets().milliseconds,
    capturedAt: new Date().toISOString(),
    host: benchmarkHost(),
    measurements: evidence,
    policy: startupEvidenceRerunPolicy,
    reference: benchmarkReference(identity),
    revision: identity.revision,
    schemaVersion: startupEvidenceSchemaVersion,
    verdict: startupBudgetVerdict(evidence),
  })}\n`;

export const writeStartupBenchmarkEvidence = async (
  evidence: StartupBenchmarkEvidence,
): Promise<void> => {
  const identity = readBenchmarkIdentity();
  await mkdir(dirname(identity.path), { mode: 0o700, recursive: true });
  await writeFile(identity.path, encodeBenchmarkEvidence(evidence, identity), {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  });
};
