import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import console from "node:console";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { cpus, loadavg, release, totalmem } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { parseArgs } from "node:util";

import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { isDirectRun, repositoryRoot } from "../dev/environment.mjs";

import {
  assertSafeFixtureGitPath,
  assertSafeOutputPath,
  requireAbsolutePath,
} from "./equivalent-token-paths.mjs";

export { assertSafeOutputPath } from "./equivalent-token-paths.mjs";

export const BENCHMARK_VERSION = "equivalent-ade-attach/v1";
export const REQUIRED_NODE_VERSION = "v24.22.1";
export const REQUIRED_ORCA_APP_VERSION = "1.4.182";
export const SCHEMA_VERSION = "maia.benchmark/equivalent-token-v1";
export const FIXTURE_SCHEMA_VERSION =
  "maia.benchmark/equivalent-token-fixture-v1";
export const QUALIFICATION_RUNS = 30;
export const QUALIFICATION_WARMUPS = 3;
export const PROCESS_TIMEOUT_MS = 8000;
export const KILL_GRACE_MS = 1000;
export const MAX_CAPTURE_BYTES = 2_097_152;
export const MAXIMUM_DIRTY_FILE_BYTES = 2_097_152;
export const REQUIRED_FIXTURE_PROJECT_COUNT = 3;

const allowedReferenceClasses = new Set([
  "github-hosted-standard-macos-15-arm64",
  "local-unqualified",
]);
const catalogRelativePath = join(
  "scripts",
  "benchmarks",
  "equivalence-cases.json",
);

/**
 * @typedef {object} PairRecord
 * @property {readonly string[]} declaredDifferences
 * @property {boolean} eligible25Percent
 * @property {string} equivalence
 * @property {string} fixture
 * @property {string} id
 * @property {string} outcome
 * @property {string} [whyForbidden]
 *
 * @typedef {object} WorkflowRecord
 * @property {boolean} eligible25Percent
 * @property {string} equivalence
 * @property {string} fixture
 * @property {string} id
 * @property {readonly string[]} [nonComparedReferences]
 * @property {string} outcome
 * @property {readonly string[]} pairIds
 * @property {number} sequenceIndex
 *
 * @typedef {object} CaseCatalog
 * @property {readonly string[]} forbiddenSurfaces
 * @property {readonly { readonly id: string }[]} maiaOnlyBudgets
 * @property {readonly PairRecord[]} pairs
 * @property {readonly WorkflowRecord[]} workflowCases
 *
 * @typedef {object} ObservedOrMissing
 * @property {number} [bytes]
 * @property {string} [digest]
 * @property {string} [id]
 * @property {string} [path]
 * @property {string} [reason]
 * @property {string} [sha256]
 * @property {string} status
 * @property {string} [value]
 *
 * @typedef {object} RunIdentity
 * @property {unknown} [ci]
 * @property {string} completeness
 * @property {ObservedOrMissing} fixture
 * @property {{ referenceClass: string }} host
 * @property {{ cli: ObservedOrMissing; node: ObservedOrMissing; nodeRuntime: string; source: { kind: string } }} maia
 * @property {{ appVersion: ObservedOrMissing; cli: ObservedOrMissing }} orca
 *
 * @typedef {object} SpawnRequest
 * @property {readonly string[]} argv
 * @property {string} command
 * @property {string} cwd
 * @property {Readonly<NodeJS.ProcessEnv>} env
 * @property {string} pairId
 * @property {"preflight" | "warmup" | "sample"} purpose
 * @property {"maia" | "orca"} side
 *
 * @typedef {object} SpawnResult
 * @property {boolean} [captureTruncated]
 * @property {number} [cliProcesses]
 * @property {boolean} [descendantLeak]
 * @property {number} [descendantProcesses]
 * @property {number} [elapsedMs]
 * @property {number} [exitCode]
 * @property {string} [signal]
 * @property {string} [stderr]
 * @property {string} [stdout]
 * @property {boolean} [timedOut]
 *
 * @typedef {(
 *   request: SpawnRequest,
 *   trackChild?: (child: import("node:child_process").ChildProcess) => void,
 * ) => SpawnResult | Promise<SpawnResult>} SpawnSample
 *
 * @typedef {object} RunnerOptions
 * @property {string} [fixturePath]
 * @property {RunIdentity} [identity]
 * @property {string} [nodeRuntime]
 * @property {string} [platform]
 * @property {string} [referenceClass]
 * @property {(interrupt: () => void) => void} [registerInterrupt]
 * @property {string} [root]
 * @property {SpawnSample} [spawnSample]
 *
 * @typedef {object} ParsedCli
 * @property {string} [fixture]
 * @property {string} mode
 * @property {string} [out]
 * @property {string} referenceClass
 *
 * @typedef {object} FixtureProject
 * @property {string} gitPath
 * @property {string} maiaProjectId
 * @property {string} name
 * @property {string} orcaProjectId
 * @property {string} orcaRepoId
 *
 * @typedef {object} FixtureManifest
 * @property {string} id
 * @property {{ environment?: string | null }} orca
 * @property {{ profile: "default"; runtimeRootOverride?: string }} maia
 * @property {number} projectCount
 * @property {readonly FixtureProject[]} projects
 * @property {string} schemaVersion
 * @property {{ maiaProjectId: string; orcaRepoSelector: string }} show
 *
 * @typedef {object} MeasuredSample
 * @property {number} approximateTokens
 * @property {boolean} captureTruncated
 * @property {1} cliProcesses
 * @property {{ reason: "not_collected"; status: "unavailable" }} cpuTimeMs
 * @property {number} descendantProcesses
 * @property {number} elapsedMs
 * @property {number} [exitCode]
 * @property {{ reason: "not_collected"; status: "unavailable" }} handles
 * @property {number} index
 * @property {1} ipcRoundTrips
 * @property {number} layerAPrimeBytes
 * @property {"json" | "text"} layerAPrimeEncoding
 * @property {number} layerBBytes
 * @property {boolean} layerBOk
 * @property {number} outputBytes
 * @property {{ reason: "not_collected"; status: "unavailable" }} peakRssBytes
 * @property {boolean} prettyPrinted
 * @property {"maia" | "orca"} side
 * @property {string | undefined} signal
 * @property {number} stderrBytes
 * @property {string} stderrSha256
 * @property {number} stdoutBytes
 * @property {string} stdoutSha256
 * @property {boolean} timedOut
 *
 * @typedef {object} FrozenArgv
 * @property {{ maia: readonly string[]; orca: readonly string[] }} c1
 * @property {{ maia: readonly string[]; orca: readonly string[] }} c2
 * @property {{ maia: readonly string[]; orca: readonly string[] }} c3
 *
 * @typedef {object} ExecutePreflightInput
 * @property {FrozenArgv} argvByCase
 * @property {CaseCatalog} catalog
 * @property {string} digest
 * @property {RunIdentity} identity
 * @property {() => boolean} interrupted
 * @property {string} maiaCommand
 * @property {readonly string[]} maiaPrefix
 * @property {FixtureManifest} manifest
 * @property {string} orcaCommand
 * @property {RunnerOptions} options
 * @property {string} root
 * @property {SpawnSample} spawnSample
 *
 * @typedef {object} NormalizedSpawn
 * @property {boolean} captureTruncated
 * @property {number} cliProcesses
 * @property {boolean} descendantLeak
 * @property {number} descendantProcesses
 * @property {number} elapsedMs
 * @property {number} [exitCode]
 * @property {string} [signal]
 * @property {string} stderr
 * @property {string} stdout
 * @property {boolean} timedOut
 *
 * @typedef {object} TimedSideInput
 * @property {readonly string[]} argv
 * @property {string} command
 * @property {string} cwd
 * @property {Readonly<NodeJS.ProcessEnv>} env
 * @property {() => boolean} interrupted
 * @property {string} pairId
 * @property {"maia" | "orca"} side
 * @property {SpawnSample} spawnSample
 *
 * @typedef {object} TimedSideResult
 * @property {readonly (number | undefined)[]} listCounts
 * @property {string} [reason]
 * @property {readonly MeasuredSample[]} samples
 */
const strictDecodeOptions = /** @type {const} */ ({
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

const commandSideSchema = Schema.Struct({
  command: Schema.Array(Schema.String),
  family: Schema.String,
});
const absentSideSchema = Schema.Struct({
  peer: Schema.Literal("none"),
  reason: Schema.String,
});
const pairSideSchema = Schema.Union([absentSideSchema, commandSideSchema]);
const equivalenceSchema = Schema.Literals([
  "equivalent",
  "forbidden",
  "maia_only",
  "near_miss",
]);
const layerBFieldsSchema = Schema.Struct({
  maia: Schema.Array(Schema.String),
  orca: Schema.Array(Schema.String),
});
const pairSchema = Schema.Struct({
  declaredDifferences: Schema.Array(Schema.String),
  eligible25Percent: Schema.Boolean,
  equivalence: equivalenceSchema,
  fixture: Schema.String,
  id: Schema.String,
  layerBFields: Schema.optionalKey(layerBFieldsSchema),
  maia: pairSideSchema,
  orca: pairSideSchema,
  outcome: Schema.String,
  whyForbidden: Schema.optionalKey(Schema.String),
});
const workflowCaseSchema = Schema.Struct({
  eligible25Percent: Schema.Boolean,
  equivalence: equivalenceSchema,
  fixture: Schema.String,
  id: Schema.String,
  nonComparedReferences: Schema.optionalKey(Schema.Array(Schema.String)),
  outcome: Schema.String,
  pairIds: Schema.Array(Schema.String),
  sequenceIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const catalogSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  forbiddenSurfaces: Schema.Array(Schema.String),
  maiaOnlyBudgets: Schema.Array(
    Schema.Struct({
      budget: Schema.String,
      id: Schema.String,
      note: Schema.String,
    }),
  ),
  pairs: Schema.Array(pairSchema),
  schemaVersion: Schema.Literal(SCHEMA_VERSION),
  workflowCases: Schema.Array(workflowCaseSchema),
});
const observedFileSchema = Schema.Struct({
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  path: Schema.String,
  sha256: Schema.String,
  status: Schema.Literal("observed"),
});
const unavailableSchema = Schema.Struct({
  reason: Schema.String,
  status: Schema.Literal("unavailable"),
});
const fileIdentitySchema = Schema.Union([
  observedFileSchema,
  unavailableSchema,
]);
const observedStringSchema = Schema.Struct({
  status: Schema.Literal("observed"),
  value: Schema.String,
});
const sourceIdentitySchema = Schema.Struct({
  digest: Schema.String,
  kind: Schema.Literals(["clean", "working-tree"]),
  revision: Schema.String,
});
const observedLoadSchema = Schema.Struct({
  fifteen: Schema.Number,
  five: Schema.Number,
  one: Schema.Number,
  status: Schema.Literal("observed"),
});
const hostSchema = Schema.Struct({
  arch: Schema.String,
  cpuCount: Schema.Int.check(Schema.isGreaterThan(0)),
  cpuModel: Schema.String,
  loadAverage: Schema.Union([
    observedLoadSchema,
    Schema.Struct({
      reason: Schema.Literal("platform_unsupported"),
      status: Schema.Literal("unavailable"),
    }),
  ]),
  memoryBytes: Schema.Int.check(Schema.isGreaterThan(0)),
  osRelease: Schema.String,
  platform: Schema.String,
  referenceClass: Schema.Literals([
    "github-hosted-standard-macos-15-arm64",
    "local-unqualified",
  ]),
});
const ciSchema = Schema.Struct({
  githubSha: Schema.String,
  runAttempt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  runId: Schema.String,
  runnerImage: Schema.String,
  runnerImageVersion: Schema.String,
  runUrl: Schema.String,
});
const fixtureSchema = Schema.Union([
  Schema.Struct({
    digest: Schema.String,
    id: Schema.String,
    status: Schema.Literal("observed"),
  }),
  unavailableSchema,
]);
const identitySchema = Schema.Struct({
  ci: Schema.optionalKey(ciSchema),
  completeness: Schema.Literals(["complete", "diagnostic"]),
  fixture: fixtureSchema,
  host: hostSchema,
  maia: Schema.Struct({
    cli: fileIdentitySchema,
    node: fileIdentitySchema,
    nodeExecutableSha256: Schema.String,
    nodeRuntime: Schema.String,
    source: sourceIdentitySchema,
  }),
  orca: Schema.Struct({
    appVersion: Schema.Union([observedStringSchema, unavailableSchema]),
    cli: fileIdentitySchema,
  }),
});
const methodologySchema = Schema.Struct({
  approximateTokenFormula: Schema.Literal("ceil(outputBytes / 4)"),
  maxCaptureBytes: Schema.Literal(MAX_CAPTURE_BYTES),
  processTimeoutMs: Schema.Literal(PROCESS_TIMEOUT_MS),
  runs: Schema.Literal(QUALIFICATION_RUNS),
  sequential: Schema.Literal(true),
  tokenProxyIsNotBilling: Schema.Literal(true),
  warmups: Schema.Literal(QUALIFICATION_WARMUPS),
});
const classifiedCaseSchema = Schema.Struct({
  declaredDifferences: Schema.Array(Schema.String),
  eligible25Percent: Schema.Boolean,
  equivalence: equivalenceSchema,
  fixture: Schema.String,
  id: Schema.String,
  meets25PercentBytes: Schema.Literal(false),
  nonComparedReferences: Schema.optionalKey(Schema.Array(Schema.String)),
  outcome: Schema.String,
  pairIds: Schema.Array(Schema.String),
  reason: Schema.Literal("dry_run_has_no_samples"),
  sequenceIndex: Schema.Int,
});
const dryRunPlanSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  capturedAt: Schema.String,
  cases: Schema.Array(classifiedCaseSchema),
  claim: Schema.Literal("No performance win is claimed."),
  identity: identitySchema,
  methodology: methodologySchema,
  mode: Schema.Literal("dry-run"),
  schemaVersion: Schema.Literal(SCHEMA_VERSION),
  verdict: Schema.Struct({
    c0: Schema.Literal("baseline"),
    c1: Schema.Literal("skipped"),
    c2: Schema.Literal("skipped"),
    c3: Schema.Literal("skipped"),
    c4: Schema.Literal("skipped"),
    overall: Schema.Literal("diagnostic"),
  }),
  winClaim: Schema.Literal(false),
});
const executeFailureReasons = [
  "artifact_missing",
  "artifact_not_regular",
  "capture_truncated",
  "descendant_leak",
  "fixture_cardinality_mismatch",
  "fixture_git_identity_unavailable",
  "fixture_identity_mismatch",
  "fixture_invalid",
  "fixture_required",
  "layer_b_incomplete",
  "maia_list_preflight_failed",
  "maia_node_unavailable",
  "node_runtime_unsupported",
  "orca_cli_not_on_path",
  "orca_list_preflight_failed",
  "orca_runtime_unavailable",
  "orca_version_mismatch",
  "parse_failure",
  "platform_unsupported",
  "qualification_sample_count",
  "runner_interrupted",
  "sample_nonzero_exit",
  "sample_timeout",
];
const executeFailureReasonSchema = Schema.Literals(
  /** @type {[string, ...string[]]} */ (executeFailureReasons),
);
const executeResultSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  claim: Schema.Literal("No performance win is claimed."),
  mode: Schema.Literal("execute"),
  nodeRuntime: Schema.String,
  reason: executeFailureReasonSchema,
  requiredNode: Schema.Literal(REQUIRED_NODE_VERSION),
  schemaVersion: Schema.Literal(SCHEMA_VERSION),
  verdict: Schema.Struct({
    overall: Schema.Literal("fail"),
  }),
  winClaim: Schema.Literal(false),
});
const fixtureProjectSchema = Schema.Struct({
  gitPath: Schema.String,
  maiaProjectId: Schema.String,
  name: Schema.String,
  orcaProjectId: Schema.String,
  orcaRepoId: Schema.String,
});
const fixtureManifestSchema = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  maia: Schema.Struct({
    profile: Schema.Literal("default"),
    runtimeRootOverride: Schema.optionalKey(Schema.String),
  }),
  orca: Schema.Struct({
    environment: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  projectCount: Schema.Literal(REQUIRED_FIXTURE_PROJECT_COUNT),
  projects: Schema.Array(fixtureProjectSchema).check(
    Schema.isBetweenLength(
      REQUIRED_FIXTURE_PROJECT_COUNT,
      REQUIRED_FIXTURE_PROJECT_COUNT,
    ),
  ),
  schemaVersion: Schema.Literal(FIXTURE_SCHEMA_VERSION),
  show: Schema.Struct({
    maiaProjectId: Schema.String,
    orcaRepoSelector: Schema.String,
  }),
});
const unavailableMetricSchema = Schema.Struct({
  reason: Schema.Literal("not_collected"),
  status: Schema.Literal("unavailable"),
});
const measuredSampleSchema = Schema.Struct({
  approximateTokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  captureTruncated: Schema.Boolean,
  cliProcesses: Schema.Literal(1),
  cpuTimeMs: unavailableMetricSchema,
  descendantProcesses: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  elapsedMs: Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)),
  exitCode: Schema.optionalKey(Schema.NullishOr(Schema.Int)),
  handles: unavailableMetricSchema,
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ipcRoundTrips: Schema.Literal(1),
  layerAPrimeBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  layerAPrimeEncoding: Schema.Literals(["json", "text"]),
  layerBBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  layerBOk: Schema.Boolean,
  outputBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  peakRssBytes: unavailableMetricSchema,
  prettyPrinted: Schema.Boolean,
  side: Schema.Literals(["maia", "orca"]),
  signal: Schema.optionalKey(Schema.NullishOr(Schema.String)),
  stderrBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  stderrSha256: Schema.String,
  stdoutBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  stdoutSha256: Schema.String,
  timedOut: Schema.Boolean,
});
const executeCaseVerdictSchema = Schema.Literals([
  "fail",
  "measured",
  "skipped",
]);
const executeCaseSchema = Schema.Struct({
  declaredDifferences: Schema.Array(Schema.String),
  eligible25Percent: Schema.Boolean,
  equivalence: equivalenceSchema,
  fixture: Schema.String,
  fixtureCardinalityOk: Schema.optionalKey(Schema.Boolean),
  id: Schema.String,
  maiaStdoutBytes: Schema.optionalKey(Schema.Array(Schema.Number)),
  maiaWorkflowMs: Schema.optionalKey(Schema.Array(Schema.Number)),
  meets15PercentLatency: Schema.optionalKey(Schema.Boolean),
  meets25PercentBytes: Schema.Boolean,
  nonComparedReferences: Schema.optionalKey(Schema.Array(Schema.String)),
  orcaStdoutBytes: Schema.optionalKey(Schema.Array(Schema.Number)),
  orcaWorkflowMs: Schema.optionalKey(Schema.Array(Schema.Number)),
  outcome: Schema.String,
  pairIds: Schema.Array(Schema.String),
  reason: Schema.String,
  samples: Schema.optionalKey(Schema.Array(measuredSampleSchema)),
  sequenceIndex: Schema.Int,
});
const executeReportSchema = Schema.Struct({
  benchmarkVersion: Schema.Literal(BENCHMARK_VERSION),
  capturedAt: Schema.String,
  cases: Schema.Array(executeCaseSchema),
  claim: Schema.Literal("No performance win is claimed."),
  identity: identitySchema,
  methodology: methodologySchema,
  mode: Schema.Literal("execute"),
  reason: Schema.optionalKey(executeFailureReasonSchema),
  schemaVersion: Schema.Literal(SCHEMA_VERSION),
  verdict: Schema.Struct({
    c0: Schema.Literal("baseline"),
    c1: executeCaseVerdictSchema,
    c2: executeCaseVerdictSchema,
    c3: executeCaseVerdictSchema,
    c4: executeCaseVerdictSchema,
    overall: Schema.Literals(["diagnostic", "fail"]),
  }),
  winClaim: Schema.Literal(false),
});

/** @param {unknown} value */
const asRecord = (value) =>
  Predicate.isObject(value) && !Array.isArray(value) ? value : undefined;

/** @param {unknown} value @param {string} key */
const readString = (value, key) => {
  const field = asRecord(value)?.[key];
  return typeof field === "string" ? field : undefined;
};

/** @param {unknown} value @param {string} key */
const readBoolean = (value, key) => {
  const field = asRecord(value)?.[key];
  return typeof field === "boolean" ? field : undefined;
};

/** @template T @param {Schema.ConstraintDecoder<T>} schema */
const decoder = (schema) =>
  Schema.decodeUnknownSync(schema, strictDecodeOptions);

/** @type {(input: unknown) => CaseCatalog} */
export const decodeEquivalenceCatalog = decoder(catalogSchema);
export const decodeDryRunPlan = decoder(dryRunPlanSchema);
export const decodeExecuteResult = decoder(executeResultSchema);
export const decodeExecuteReport = decoder(executeReportSchema);
/** @type {(input: unknown) => FixtureManifest} */
export const decodeEquivalentTokenFixture = decoder(fixtureManifestSchema);
/** @type {(input: unknown) => RunIdentity} */
export const decodeIdentity = decoder(identitySchema);

/** @param {string} [root] */
export const loadEquivalenceCases = (root = repositoryRoot) =>
  decodeEquivalenceCatalog(
    JSON.parse(readFileSync(resolve(root, catalogRelativePath), "utf8")),
  );

/** @param {{ readonly eligible25Percent: boolean; readonly equivalence: string; readonly id: string; readonly whyForbidden?: string }} pair */
const classificationFromPair = (pair) => ({
  eligible25Percent: pair.eligible25Percent,
  equivalence: pair.equivalence,
  id: pair.id,
  whyForbidden: pair.whyForbidden,
});

/** @param {{ readonly eligible25Percent: boolean; readonly equivalence: string; readonly id: string }} workflow */
const classificationFromWorkflow = (workflow) => ({
  eligible25Percent: workflow.eligible25Percent,
  equivalence: workflow.equivalence,
  id: workflow.id,
});

/** @param {CaseCatalog} catalog @param {string} name */
const classifyUnknownName = (catalog, name) => {
  if (catalog.forbiddenSurfaces.includes(name)) {
    return { eligible25Percent: false, equivalence: "forbidden", id: name };
  }
  if (catalog.maiaOnlyBudgets.some((entry) => entry.id === name)) {
    return { eligible25Percent: false, equivalence: "maia_only", id: name };
  }
  throw new Error(`Unknown equivalent-token surface ${name} failed closed.`);
};

/** @param {CaseCatalog} catalog @param {string} name */
export const classifyNamedSurface = (catalog, name) => {
  const pair = catalog.pairs.find((entry) => entry.id === name);
  if (pair !== undefined) return classificationFromPair(pair);
  const workflow = catalog.workflowCases.find((entry) => entry.id === name);
  if (workflow !== undefined) return classificationFromWorkflow(workflow);
  return classifyUnknownName(catalog, name);
};

/** @param {number} outputBytes */
export const approximateTokens = (outputBytes) => {
  if (!Number.isSafeInteger(outputBytes) || outputBytes < 0) {
    throw new Error("Output bytes must be a non-negative integer.");
  }
  return Math.ceil(outputBytes / 4);
};

/** @param {readonly number[]} samples */
const requireFiniteNonNegativeSamples = (samples) => {
  if (samples.length === 0) {
    throw new Error("A benchmark distribution is empty.");
  }
  if (
    samples.some(
      (sample) =>
        typeof sample !== "number" || !Number.isFinite(sample) || sample < 0,
    )
  ) {
    throw new Error(
      "A benchmark distribution contains a missing, negative, or non-finite sample.",
    );
  }
};

/** @param {readonly number[]} samples @param {number} fraction */
export const percentileIndex = (samples, fraction) => {
  requireFiniteNonNegativeSamples(samples);
  const ordered = samples.toSorted((left, right) => left - right);
  const value = ordered[Math.ceil(ordered.length * fraction) - 1];
  if (value === undefined) {
    throw new Error("A benchmark percentile is missing.");
  }
  return value;
};

/** @param {readonly number[]} samples */
export const summarizeNumericSamples = (samples) => {
  requireFiniteNonNegativeSamples(samples);
  const ordered = samples.toSorted((left, right) => left - right);
  return {
    max: percentileIndex(samples, 1),
    ordered,
    p50: percentileIndex(samples, 0.5),
    p95: percentileIndex(samples, 0.95),
    samples: [...samples],
  };
};

/** @param {readonly number[]} samples */
export const summarizeQualificationSamples = (samples) => {
  if (samples.length !== QUALIFICATION_RUNS) {
    throw new Error(
      "A qualification distribution must contain exactly 30 samples.",
    );
  }
  return summarizeNumericSamples(samples);
};

/** @param {string} left @param {string} right */
const compareCodeUnits = (left, right) => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

/** @param {unknown} value @returns {unknown} */
export const sortJsonValue = (value) => {
  if (Array.isArray(value)) {
    return value.map((entry) => sortJsonValue(/** @type {unknown} */ (entry)));
  }
  const record = asRecord(value);
  if (record === undefined) return value;
  return Object.fromEntries(
    Object.keys(record)
      .toSorted(compareCodeUnits)
      .map((key) => [key, sortJsonValue(record[key])]),
  );
};

/** @param {unknown} value */
export const compactStableJson = (value) =>
  JSON.stringify(sortJsonValue(value));

/** @param {Record<string, unknown>} record */
const stripOrcaVolatiles = (record) => {
  const { id: _requestId, ...withoutId } = record;
  const metadata = asRecord(withoutId._meta);
  if (metadata === undefined) return withoutId;
  const { runtimeId: _runtimeId, ...restMetadata } = metadata;
  return { ...withoutId, _meta: restMetadata };
};

/** @param {"maia" | "orca"} side @param {unknown} value */
export const stripDocumentedVolatiles = (side, value) => {
  const record = asRecord(value);
  if (record === undefined || side !== "orca") return value;
  return stripOrcaVolatiles(record);
};

/** @param {string} text @param {unknown} value */
const encodeParsedJson = (text, value) =>
  /** @type {{ encoding: "json"; prettyPrinted: boolean; value: unknown }} */ ({
    encoding: "json",
    prettyPrinted: text !== JSON.stringify(value),
    value,
  });

/**
 * @param {string} text
 * @returns {{ encoding: "json"; prettyPrinted: boolean; value: unknown } | { encoding: "text"; prettyPrinted: boolean }}
 */
export const parseJsonEncoding = (text) => {
  try {
    return encodeParsedJson(text, JSON.parse(text));
  } catch {
    return { encoding: "text", prettyPrinted: false };
  }
};

/**
 * @param {"maia" | "orca"} side
 * @param {{ readonly encoding: "json"; readonly prettyPrinted: boolean; readonly value: unknown }} parsed
 */
const normalizeJsonLayerAPrime = (side, parsed) => {
  const compact = compactStableJson(
    stripDocumentedVolatiles(side, parsed.value),
  );
  return {
    bytes: Buffer.byteLength(compact, "utf8"),
    encoding: "json",
    prettyPrinted: parsed.prettyPrinted,
    value: JSON.parse(compact),
  };
};

/** @param {"maia" | "orca"} side @param {string} text */
export const normalizeLayerAPrime = (side, text) => {
  const parsed = parseJsonEncoding(text);
  if (parsed.encoding !== "json") {
    return {
      bytes: Buffer.byteLength(text, "utf8"),
      encoding: "text",
      prettyPrinted: false,
    };
  }
  return normalizeJsonLayerAPrime(side, parsed);
};

/** @param {{ readonly errorCode?: string; readonly lifecycle?: string; readonly ok?: unknown; readonly profile?: unknown; readonly retryable?: boolean }} fields */
const e1MaiaOk = (fields) =>
  (fields.ok === true &&
    fields.lifecycle !== undefined &&
    fields.profile !== undefined) ||
  (fields.ok === false &&
    fields.errorCode !== undefined &&
    fields.retryable !== undefined);

/** @param {unknown} value */
const extractE1Maia = (value) => {
  const record = asRecord(value);
  const result = asRecord(record?.result);
  const error = asRecord(record?.error);
  const fields = {
    errorCode: readString(error, "code"),
    lifecycle: readString(result, "lifecycle"),
    nextStep: readString(asRecord(result?.processResources), "nextStep"),
    ok: record?.ok,
    profile: result?.profile,
    retryable: readBoolean(error, "retryable"),
  };
  return { fields, layerBOk: e1MaiaOk(fields) };
};

/** @param {{ readonly appVersion?: string; readonly errorCode?: string; readonly ok?: unknown; readonly reachable?: unknown; readonly state?: string }} fields */
const e1OrcaOk = (fields) =>
  (fields.ok === true &&
    fields.appVersion !== undefined &&
    fields.reachable !== undefined &&
    fields.state !== undefined) ||
  (fields.ok === false && fields.errorCode !== undefined);

/** @param {unknown} value */
const extractE1Orca = (value) => {
  const record = asRecord(value);
  const runtime = asRecord(asRecord(record?.result)?.runtime);
  const fields = {
    appVersion: readString(runtime, "appVersion"),
    errorCode: readString(asRecord(record?.error), "code"),
    ok: record?.ok,
    reachable: runtime?.reachable,
    state: readString(runtime, "state"),
  };
  return { fields, layerBOk: e1OrcaOk(fields) };
};

/**
 * @param {unknown} value
 * @param {string} listKey
 * @param {string} nameKey
 */
const extractNamedList = (value, listKey, nameKey) => {
  const result = asRecord(asRecord(value)?.result);
  const items = result?.[listKey];
  if (!Array.isArray(items)) {
    return {
      fields: { items: [], nextCursor: result?.nextCursor },
      layerBOk: false,
    };
  }
  const records = items.map((item) => ({
    id: readString(item, "id"),
    name: readString(item, nameKey),
  }));
  return {
    fields: { items: records, nextCursor: result?.nextCursor },
    layerBOk:
      records.length > 0 &&
      records.every(
        (entry) => entry.id !== undefined && entry.name !== undefined,
      ),
  };
};

/** @param {unknown} value */
const extractE2Maia = (value) => extractNamedList(value, "items", "name");

/** @param {unknown} value */
const extractE2Orca = (value) =>
  extractNamedList(value, "projects", "displayName");

/** @param {unknown} value */
const e3Record = (value) => {
  const result = asRecord(asRecord(value)?.result);
  return asRecord(result?.project) ?? result;
};

/** @param {{ readonly id?: string; readonly name?: string; readonly repositories?: ReadonlyArray<string | undefined> }} fields */
const e3MaiaOk = (fields) =>
  fields.id !== undefined &&
  fields.name !== undefined &&
  Array.isArray(fields.repositories) &&
  fields.repositories.length > 0 &&
  fields.repositories.every((entry) => entry !== undefined);

/** @param {unknown} value */
const extractE3Maia = (value) => {
  const project = e3Record(value);
  const repositories = project?.repositories;
  const fields = {
    id: readString(project, "id"),
    name: readString(project, "name"),
    repositories: Array.isArray(repositories)
      ? repositories.map((entry) => readString(entry, "id"))
      : undefined,
  };
  return { fields, layerBOk: e3MaiaOk(fields) };
};

/** @param {{ readonly canonicalKey?: string; readonly id?: string; readonly name?: string; readonly path?: string }} fields */
const e3OrcaOk = (fields) =>
  fields.id !== undefined &&
  fields.name !== undefined &&
  (fields.path !== undefined || fields.canonicalKey !== undefined);

/** @param {unknown} value */
const extractE3Orca = (value) => {
  const result = asRecord(asRecord(value)?.result) ?? asRecord(value);
  const repo = asRecord(result?.repo) ?? result;
  const fields = {
    canonicalKey: readString(repo, "canonicalKey"),
    id: readString(repo, "id"),
    name: readString(repo, "name") ?? readString(repo, "displayName"),
    path: readString(repo, "path"),
  };
  return { fields, layerBOk: e3OrcaOk(fields) };
};

/** @param {string} pairId @param {"maia" | "orca"} side */
const layerBExtractor = (pairId, side) => {
  if (pairId === "E1") return side === "maia" ? extractE1Maia : extractE1Orca;
  if (pairId === "E2") return side === "maia" ? extractE2Maia : extractE2Orca;
  if (pairId === "E3") return side === "maia" ? extractE3Maia : extractE3Orca;
  return;
};

/** @param {string} pairId @param {"maia" | "orca"} side @param {unknown} value */
export const extractLayerB = (pairId, side, value) => {
  const extractor = layerBExtractor(pairId, side);
  if (extractor === undefined) {
    return { fields: {}, layerBOk: false, reason: "not_equivalent_pair" };
  }
  return extractor(value);
};

/**
 * @param {{
 *   readonly equivalence: string;
 *   readonly layerBOk: boolean;
 *   readonly maiaStdoutBytes: readonly number[];
 *   readonly orcaStdoutBytes: readonly number[];
 * }} input
 */
const ineligibleByteGate = (input) => ({
  eligible: false,
  meets25PercentBytes: false,
  reason:
    input.equivalence === "equivalent"
      ? "layer_b_incomplete"
      : "not_equivalent_pair",
});

/**
 * @param {{
 *   readonly maiaStdoutBytes: readonly number[];
 *   readonly orcaStdoutBytes: readonly number[];
 * }} input
 */
const compareEquivalentBytes = (input) => {
  const maia = summarizeQualificationSamples(input.maiaStdoutBytes);
  const orca = summarizeQualificationSamples(input.orcaStdoutBytes);
  if (orca.p50 === 0 || orca.max === 0) {
    return {
      eligible: true,
      meets25PercentBytes: false,
      reason: "orca_zero_bytes",
    };
  }
  return {
    byteRatio: maia.p50 / orca.p50,
    eligible: true,
    maia,
    meets25PercentBytes:
      maia.p50 <= 0.75 * orca.p50 && maia.max <= 0.75 * orca.max,
    orca,
  };
};

/**
 * @param {{
 *   readonly equivalence: string;
 *   readonly fixtureCardinalityOk?: boolean;
 *   readonly layerBOk: boolean;
 *   readonly maiaStdoutBytes: readonly number[];
 *   readonly orcaStdoutBytes: readonly number[];
 * }} input
 */
const fixtureCardinalityRejected = (input) =>
  input.fixtureCardinalityOk === false
    ? {
        eligible: false,
        meets25PercentBytes: false,
        reason: "fixture_cardinality_mismatch",
      }
    : compareEquivalentBytes(input);

/**
 * @param {{
 *   readonly equivalence: string;
 *   readonly fixtureCardinalityOk?: boolean;
 *   readonly layerBOk: boolean;
 *   readonly maiaStdoutBytes: readonly number[];
 *   readonly orcaStdoutBytes: readonly number[];
 * }} input
 */
export const evaluateByteGate = (input) =>
  input.equivalence === "equivalent" && input.layerBOk
    ? fixtureCardinalityRejected(input)
    : ineligibleByteGate(input);

/** @param {string} [value] */
export const parseReferenceClass = (value) => {
  if (value === undefined) return "local-unqualified";
  if (allowedReferenceClasses.has(value)) return value;
  throw new Error("The equivalent-token reference class is not allowed.");
};

/** @param {Readonly<Record<string, boolean | string | undefined>>} values @returns {ParsedCli} */
const interpretArguments = (values) => {
  if (values["dry-run"] === true && values.execute === true) {
    throw new Error("Choose either --dry-run or --execute.");
  }
  return {
    fixture: typeof values.fixture === "string" ? values.fixture : undefined,
    mode: values.execute === true ? "execute" : "dry-run",
    out: typeof values.out === "string" ? values.out : undefined,
    referenceClass: parseReferenceClass(
      typeof values["reference-class"] === "string"
        ? values["reference-class"]
        : undefined,
    ),
  };
};

const booleanFlag = /** @type {const} */ ({ type: "boolean" });
const stringFlag = /** @type {const} */ ({ type: "string" });
/** @type {import("node:util").ParseArgsOptionsConfig} */
const cliFlagOptions = Object.fromEntries([
  ["dry-run", booleanFlag],
  ["execute", booleanFlag],
  ["fixture", stringFlag],
  ["out", stringFlag],
  ["reference-class", stringFlag],
]);

/** @param {readonly string[]} argumentList @returns {ParsedCli} */
export const parseEquivalentTokenArguments = (argumentList) => {
  const { values } = parseArgs({
    args: [...argumentList],
    options: cliFlagOptions,
    strict: true,
  });
  return interpretArguments(
    /** @type {Readonly<Record<string, boolean | string | undefined>>} */ (
      values
    ),
  );
};

const gitProcessEnvironment = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) => typeof value === "string" && !name.startsWith("GIT_"),
    ),
  );

/** @param {string} root @param {readonly string[]} argumentList */
const runGit = (root, argumentList) => {
  const result = spawnSync("git", [...argumentList], {
    cwd: root,
    encoding: "utf8",
    env: gitProcessEnvironment(),
    timeout: PROCESS_TIMEOUT_MS,
  });
  if (result.status !== 0 || typeof result.stdout !== "string") {
    throw new Error("The repository identity could not be read.");
  }
  return result.stdout;
};

/** @param {string} porcelain */
const porcelainZEntries = (porcelain) => {
  const tokens = porcelain.split("\0").filter((token) => token.length > 0);
  const reduced = tokens.reduce(
    (state, token) => {
      if (state.expectOrigin) {
        if (token.length === 0) {
          throw new Error("The repository identity could not be read.");
        }
        return { entries: state.entries, expectOrigin: false };
      }
      if (token.length < 3) {
        throw new Error("The repository identity could not be read.");
      }
      const status = token.slice(0, 2);
      return {
        entries: [...state.entries, { path: token.slice(3), status }],
        expectOrigin: status.includes("C") || status.includes("R"),
      };
    },
    /** @type {{ entries: { path: string; status: string }[]; expectOrigin: boolean }} */ ({
      entries: [],
      expectOrigin: false,
    }),
  );
  if (reduced.expectOrigin) {
    throw new Error("The repository identity could not be read.");
  }
  return reduced.entries;
};

/** @param {string} root @param {string} relativePath */
const hashRepositoryPath = (root, relativePath) => {
  const path = resolve(root, relativePath);
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (metadata === undefined) return "deleted";
  if (metadata.isSymbolicLink()) return "symlink";
  if (!metadata.isFile()) return "not_regular";
  if (metadata.size > MAXIMUM_DIRTY_FILE_BYTES)
    return `oversized:${String(metadata.size)}`;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
};

/** @param {string} root @param {{ path: string; status: string }} entry */
const describeDirtyEntry = (root, entry) =>
  `${entry.status}\t${entry.path}\t${hashRepositoryPath(root, entry.path)}`;

/** @param {string} root @param {string} porcelain */
const digestDirtyTree = (root, porcelain) => {
  const entries = porcelainZEntries(porcelain);
  if (entries.length === 0) {
    throw new Error("The repository identity could not be read.");
  }
  return createHash("sha256")
    .update(
      entries
        .map((entry) => describeDirtyEntry(root, entry))
        .toSorted(compareCodeUnits)
        .join("\n"),
    )
    .digest("hex");
};

/** @param {string} root */
export const collectSourceIdentity = (root) => {
  const revision = runGit(root, ["rev-parse", "HEAD"]).replace(/[\n\r]+$/u, "");
  const porcelain = runGit(root, ["status", "--porcelain", "-z", "-uall"]);
  if (porcelain.length === 0) {
    return { digest: revision, kind: "clean", revision };
  }
  return {
    digest: digestDirtyTree(root, porcelain),
    kind: "working-tree",
    revision,
  };
};

/** @param {string} [platform] @param {readonly number[]} [averages] */
export const observeLoadAverage = (
  platform = process.platform,
  averages = loadavg(),
) => {
  const [one, five, fifteen] = averages;
  if (platform !== "darwin" && platform !== "linux") {
    return { reason: "platform_unsupported", status: "unavailable" };
  }
  if (
    typeof one !== "number" ||
    typeof five !== "number" ||
    typeof fifteen !== "number" ||
    !Number.isFinite(one) ||
    !Number.isFinite(five) ||
    !Number.isFinite(fifteen)
  ) {
    return { reason: "platform_unsupported", status: "unavailable" };
  }
  return { fifteen, five, one, status: "observed" };
};

/** @param {string} referenceClass */
export const observeHostIdentity = (referenceClass) => {
  const processors = cpus();
  const processor = processors[0];
  if (processor === undefined || processor.model.trim() === "") {
    throw new Error("The host identity is invalid.");
  }
  return {
    arch: process.arch,
    cpuCount: processors.length,
    cpuModel: processor.model,
    loadAverage: observeLoadAverage(),
    memoryBytes: totalmem(),
    osRelease: release(),
    platform: process.platform,
    referenceClass: parseReferenceClass(referenceClass),
  };
};

/** @param {string} path */
export const observeFileIdentity = (path) => {
  const metadata = lstatSync(path, { throwIfNoEntry: false });
  if (metadata === undefined) {
    return { reason: "artifact_missing", status: "unavailable" };
  }
  if (metadata.isSymbolicLink() || !metadata.isFile()) {
    return { reason: "artifact_not_regular", status: "unavailable" };
  }
  return {
    bytes: metadata.size,
    path,
    sha256: createHash("sha256").update(readFileSync(path)).digest("hex"),
    status: "observed",
  };
};

/** @param {string} name */
const resolveExecutable = (name) =>
  (process.env.PATH ?? "")
    .split(delimiter)
    .map((directory) => join(directory, name))
    .find((candidate) => existsSync(candidate));

export const observeOrcaCliIdentity = () => {
  const located = resolveExecutable("orca");
  if (located === undefined) {
    return { reason: "orca_cli_not_on_path", status: "unavailable" };
  }
  return observeFileIdentity(realpathSync(located));
};

/** @param {RunIdentity} identity */
export const classifyIdentityCompleteness = (identity) => {
  if (identity.ci === undefined) return "diagnostic";
  if (identity.fixture.status !== "observed") return "diagnostic";
  if (identity.maia.cli.status !== "observed") return "diagnostic";
  if (identity.maia.node.status !== "observed") return "diagnostic";
  if (identity.maia.nodeRuntime !== REQUIRED_NODE_VERSION) return "diagnostic";
  if (identity.maia.source.kind === "working-tree") return "diagnostic";
  if (identity.orca.appVersion.status !== "observed") return "diagnostic";
  if (identity.orca.cli.status !== "observed") return "diagnostic";
  if (identity.host.referenceClass === "local-unqualified") return "diagnostic";
  return "complete";
};

/** @param {string} root */
const sha256File = (root) =>
  createHash("sha256").update(readFileSync(root)).digest("hex");

/**
 * @param {string} root
 * @param {string} referenceClass
 * @param {{
 *   readonly fixture?: RunIdentity["fixture"];
 *   readonly orcaAppVersion?: RunIdentity["orca"]["appVersion"];
 * }} [overrides]
 */
const identityDraft = (root, referenceClass, overrides) => ({
  fixture: overrides?.fixture ?? {
    reason: "dry_run_does_not_populate_fixture",
    status: "unavailable",
  },
  host: observeHostIdentity(referenceClass),
  maia: {
    cli: observeFileIdentity(resolve(root, "apps/cli/dist/bin/maia.mjs")),
    node: observeFileIdentity(
      resolve(root, "services/node/dist/bin/maia-node-main.mjs"),
    ),
    nodeExecutableSha256: sha256File(process.execPath),
    nodeRuntime: process.version,
    source: collectSourceIdentity(root),
  },
  orca: {
    appVersion: overrides?.orcaAppVersion ?? {
      reason: "dry_run_does_not_query_orca",
      status: "unavailable",
    },
    cli: observeOrcaCliIdentity(),
  },
});

/**
 * @param {RunnerOptions & {
 *   readonly fixture?: RunIdentity["fixture"];
 *   readonly orcaAppVersion?: RunIdentity["orca"]["appVersion"];
 * }} [options]
 */
export const collectRunIdentity = (options) => {
  const draft = identityDraft(
    options?.root ?? repositoryRoot,
    options?.referenceClass ?? "local-unqualified",
    {
      fixture: options?.fixture,
      orcaAppVersion: options?.orcaAppVersion,
    },
  );
  return decodeIdentity({
    ...draft,
    completeness: classifyIdentityCompleteness({
      ...draft,
      completeness: "diagnostic",
    }),
  });
};

/** @param {WorkflowRecord} workflow @param {CaseCatalog} catalog */
const classifyWorkflowCase = (workflow, catalog) => {
  workflow.pairIds.forEach((pairId) => {
    classifyNamedSurface(catalog, pairId);
  });
  return {
    declaredDifferences: workflow.pairIds.flatMap(
      (pairId) =>
        catalog.pairs.find((entry) => entry.id === pairId)
          ?.declaredDifferences ?? [],
    ),
    eligible25Percent: workflow.eligible25Percent,
    equivalence: workflow.equivalence,
    fixture: workflow.fixture,
    id: workflow.id,
    meets25PercentBytes: false,
    ...(workflow.nonComparedReferences === undefined
      ? {}
      : { nonComparedReferences: workflow.nonComparedReferences }),
    outcome: workflow.outcome,
    pairIds: workflow.pairIds,
    reason: "dry_run_has_no_samples",
    sequenceIndex: workflow.sequenceIndex,
  };
};

const methodology = {
  approximateTokenFormula: "ceil(outputBytes / 4)",
  maxCaptureBytes: MAX_CAPTURE_BYTES,
  processTimeoutMs: PROCESS_TIMEOUT_MS,
  runs: QUALIFICATION_RUNS,
  sequential: true,
  tokenProxyIsNotBilling: true,
  warmups: QUALIFICATION_WARMUPS,
};

const dryRunVerdict = {
  c0: "baseline",
  c1: "skipped",
  c2: "skipped",
  c3: "skipped",
  c4: "skipped",
  overall: "diagnostic",
};

/** @param {RunnerOptions} [options] */
export const createDryRunPlan = (options) => {
  const identity = options?.identity;
  const referenceClass = options?.referenceClass ?? "local-unqualified";
  const root = options?.root ?? repositoryRoot;
  const catalog = loadEquivalenceCases(root);
  const cases = catalog.workflowCases
    .toSorted((left, right) => left.sequenceIndex - right.sequenceIndex)
    .map((workflow) => classifyWorkflowCase(workflow, catalog));
  return decodeDryRunPlan({
    benchmarkVersion: BENCHMARK_VERSION,
    capturedAt: new Date().toISOString(),
    cases,
    claim: "No performance win is claimed.",
    identity: identity ?? collectRunIdentity({ referenceClass, root }),
    methodology,
    mode: "dry-run",
    schemaVersion: SCHEMA_VERSION,
    verdict: dryRunVerdict,
    winClaim: false,
  });
};

/** @param {string} reason @param {string} nodeRuntime */
const executeFailure = (reason, nodeRuntime) =>
  decodeExecuteResult({
    benchmarkVersion: BENCHMARK_VERSION,
    claim: "No performance win is claimed.",
    mode: "execute",
    nodeRuntime,
    reason,
    requiredNode: REQUIRED_NODE_VERSION,
    schemaVersion: SCHEMA_VERSION,
    verdict: { overall: "fail" },
    winClaim: false,
  });

/** @param {string} root */
export const readPinnedNodeVersion = (root) =>
  readFileSync(resolve(root, ".node-version"), "utf8").trim();

/**
 * @param {{
 *   readonly nodeRuntime?: string;
 *   readonly root?: string;
 * }} [options]
 */
export const createExecuteUnsupportedResult = (options) => {
  const nodeRuntime = options?.nodeRuntime ?? process.version;
  const root = options?.root ?? repositoryRoot;
  const pinned = readPinnedNodeVersion(root);
  if (pinned !== "24.22.1") {
    throw new Error("The repository Node pin is not 24.22.1.");
  }
  return executeFailure(
    nodeRuntime === REQUIRED_NODE_VERSION
      ? "fixture_required"
      : "node_runtime_unsupported",
    nodeRuntime,
  );
};

const redactedChildEnvironmentNames = new Set([
  "ORCA_CLOUD_AUTH_TOKEN",
  "ORCA_PAIRING_CODE",
]);
const notCollected = /** @type {const} */ ({
  reason: "not_collected",
  status: "unavailable",
});

/** @param {Buffer | string} value */
const sha256Bytes = (value) => createHash("sha256").update(value).digest("hex");

/** @param {string} path */
const readGitHead = (path) => {
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: path,
    encoding: "utf8",
    env: gitProcessEnvironment(),
    timeout: PROCESS_TIMEOUT_MS,
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return;
  const head = result.stdout.replace(/[\n\r]+$/u, "");
  return head.length === 0 ? undefined : head;
};

/**
 * @param {unknown} value
 * @param {string} root
 * @returns {FixtureManifest}
 */
export const parseEquivalentTokenFixture = (value, root) => {
  try {
    const manifest = decodeEquivalentTokenFixture(value);
    const first = manifest.projects[0];
    if (first === undefined) throw new Error("fixture_invalid");
    if (manifest.show.maiaProjectId !== first.maiaProjectId) {
      throw new Error("fixture_invalid");
    }
    if (manifest.show.orcaRepoSelector !== `id:${first.orcaRepoId}`) {
      throw new Error("fixture_invalid");
    }
    if (manifest.maia.runtimeRootOverride !== undefined) {
      requireAbsolutePath(manifest.maia.runtimeRootOverride);
    }
    manifest.projects.forEach((project) => {
      assertSafeFixtureGitPath(project.gitPath, root);
    });
    return manifest;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("fixture_")) {
      throw error;
    }
    throw new Error("fixture_invalid");
  }
};

/** @param {string} fixturePath @param {string} root */
export const loadEquivalentTokenFixture = (fixturePath, root) => {
  try {
    return parseEquivalentTokenFixture(
      JSON.parse(readFileSync(fixturePath, "utf8")),
      root,
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("fixture_")) {
      throw error;
    }
    throw new Error("fixture_invalid");
  }
};

/** @param {FixtureManifest} manifest */
export const digestEquivalentTokenFixture = (manifest) => {
  const gitPaths = manifest.projects.map((project) => {
    const metadata = lstatSync(project.gitPath, { throwIfNoEntry: false });
    if (
      metadata === undefined ||
      metadata.isSymbolicLink() ||
      !metadata.isDirectory()
    ) {
      throw new Error("fixture_invalid");
    }
    const head = readGitHead(project.gitPath);
    if (head === undefined) {
      throw new Error("fixture_git_identity_unavailable");
    }
    return { gitPath: project.gitPath, head, kind: "directory" };
  });
  return sha256Bytes(
    compactStableJson({
      gitPaths,
      id: manifest.id,
      maia: manifest.maia,
      orca: manifest.orca,
      projectCount: manifest.projectCount,
      projects: manifest.projects,
      show: manifest.show,
    }),
  );
};

/** @param {number} pid */
const processExists = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** @param {number} pid */
const descendantPids = (pid) => {
  const result = spawnSync("pgrep", ["-P", String(pid)], {
    encoding: "utf8",
    timeout: PROCESS_TIMEOUT_MS,
  });
  if (result.error !== undefined || result.status !== 0) return [];
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
};

/** @param {import("node:child_process").ChildProcess} child */
const childStillRunning = (child) =>
  child.exitCode == undefined && child.signalCode == undefined;

/** @param {import("node:child_process").ChildProcess} child */
const waitForChildExit = (child) => {
  /** @type {Promise<void>} */
  const closed = new Promise((resolveWait) => {
    if (!childStillRunning(child)) {
      resolveWait();
      return;
    }
    child.once("exit", () => {
      resolveWait();
    });
    child.once("error", () => {
      resolveWait();
    });
  });
  return closed;
};

/** @param {import("node:child_process").ChildProcess} child */
const terminateChild = (child) => {
  if (!childStillRunning(child)) return;
  child.kill("SIGTERM");
  const killer = setTimeout(() => {
    if (childStillRunning(child)) child.kill("SIGKILL");
  }, KILL_GRACE_MS);
  killer.unref();
};

/** @param {unknown} chunk */
const asNodeBuffer = (chunk) =>
  Buffer.isBuffer(chunk) ? Buffer.from(chunk) : Buffer.from(String(chunk));

/**
 * @param {{ chunks: Buffer[]; truncated: boolean }} state
 * @param {unknown} chunk
 * @param {import("node:stream").Readable} stream
 */
const pushCappedChunk = (state, chunk, stream) => {
  if (state.truncated) return;
  const buffer = asNodeBuffer(chunk);
  const used = state.chunks.reduce((sum, part) => sum + part.length, 0);
  if (used + buffer.length > MAX_CAPTURE_BYTES) {
    state.chunks.push(buffer.subarray(0, MAX_CAPTURE_BYTES - used));
    state.truncated = true;
    stream.pause();
    return;
  }
  state.chunks.push(buffer);
};

/**
 * @param {import("node:stream").Readable | undefined} stream
 * @returns {{ chunks: Buffer[]; truncated: boolean }}
 */
const collectCappedStream = (stream) => {
  const state = { chunks: /** @type {Buffer[]} */ ([]), truncated: false };
  stream?.on("data", (chunk) => {
    pushCappedChunk(state, chunk, stream);
  });
  return state;
};

/**
 * @param {{
 *   readonly extras: Partial<NormalizedSpawn>;
 *   readonly started: bigint;
 *   readonly stderr: { chunks: Buffer[]; truncated: boolean };
 *   readonly stdout: { chunks: Buffer[]; truncated: boolean };
 * }} input
 */
const finishSpawn = (input) => ({
  captureTruncated: input.stdout.truncated || input.stderr.truncated,
  cliProcesses: 1,
  descendantLeak: input.extras.descendantLeak === true,
  descendantProcesses: input.extras.descendantProcesses ?? 0,
  elapsedMs: Number(process.hrtime.bigint() - input.started) / 1_000_000,
  exitCode: input.extras.exitCode,
  signal: input.extras.signal,
  stderr: Buffer.concat(input.stderr.chunks).toString("utf8"),
  stdout: Buffer.concat(input.stdout.chunks).toString("utf8"),
  timedOut: input.extras.timedOut === true,
});

/** @param {number | undefined} pid */
const leftoverAfterExit = (pid) =>
  typeof pid === "number" &&
  (processExists(pid) || descendantPids(pid).length > 0);

/** @param {SpawnRequest} request */
const startMeasuredChild = (request) =>
  spawn(request.command, [...request.argv], {
    cwd: request.cwd,
    detached: false,
    env: { ...request.env },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

/** @param {import("node:child_process").ChildProcess} child @param {() => void} onTimeout */
const startSpawnTimer = (child, onTimeout) =>
  setTimeout(() => {
    onTimeout();
    terminateChild(child);
  }, PROCESS_TIMEOUT_MS);

/**
 * @param {{
 *   readonly child: import("node:child_process").ChildProcess;
 *   readonly resolvePromise: (value: SpawnResult) => void;
 *   readonly started: bigint;
 * }} input
 */
const wireSpawnEvents = (input) => {
  const stdout = collectCappedStream(input.child.stdout ?? undefined);
  const stderr = collectCappedStream(input.child.stderr ?? undefined);
  const state = { timedOut: false };
  const timer = startSpawnTimer(input.child, () => {
    state.timedOut = true;
  });
  bindSpawnCompletion({ ...input, state, stderr, stdout, timer });
};

/**
 * @param {{
 *   readonly child: import("node:child_process").ChildProcess;
 *   readonly resolvePromise: (value: SpawnResult) => void;
 *   readonly started: bigint;
 *   readonly state: { timedOut: boolean };
 *   readonly stderr: { chunks: Buffer[]; truncated: boolean };
 *   readonly stdout: { chunks: Buffer[]; truncated: boolean };
 *   readonly timer: NodeJS.Timeout;
 * }} input
 */
const bindSpawnCompletion = (input) => {
  input.child.on("error", () => {
    clearTimeout(input.timer);
    input.resolvePromise(
      finishSpawn({
        extras: { exitCode: 1, timedOut: input.state.timedOut },
        started: input.started,
        stderr: input.stderr,
        stdout: input.stdout,
      }),
    );
  });
  input.child.on("exit", (code, signal) => {
    clearTimeout(input.timer);
    input.resolvePromise(
      spawnExitResult({
        child: input.child,
        code,
        signal,
        started: input.started,
        stderr: input.stderr,
        stdout: input.stdout,
        timedOut: input.state.timedOut,
      }),
    );
  });
};

/**
 * @param {{
 *   readonly child: import("node:child_process").ChildProcess;
 *   readonly code: number | null;
 *   readonly signal: NodeJS.Signals | null;
 *   readonly started: bigint;
 *   readonly stderr: { chunks: Buffer[]; truncated: boolean };
 *   readonly stdout: { chunks: Buffer[]; truncated: boolean };
 *   readonly timedOut: boolean;
 * }} input
 */
const spawnExitResult = (input) => {
  const leftover = leftoverAfterExit(input.child.pid);
  return finishSpawn({
    extras: {
      descendantLeak: leftover,
      descendantProcesses: leftover ? 1 : 0,
      exitCode: input.code ?? undefined,
      signal: input.signal ?? undefined,
      timedOut: input.timedOut,
    },
    started: input.started,
    stderr: input.stderr,
    stdout: input.stdout,
  });
};

/**
 * @param {SpawnRequest} request
 * @param {(child: import("node:child_process").ChildProcess) => void} [trackChild]
 */
export const spawnMeasuredProcess = (request, trackChild) =>
  new Promise((resolvePromise) => {
    const child = startMeasuredChild(request);
    trackChild?.(child);
    wireSpawnEvents({
      child,
      resolvePromise,
      started: process.hrtime.bigint(),
    });
  });

/** @param {FixtureManifest} manifest @param {"maia" | "orca"} side */
const childProcessEnvironment = (manifest, side) => {
  const environment = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name, value]) =>
        typeof value === "string" &&
        !name.startsWith("GIT_") &&
        !redactedChildEnvironmentNames.has(name),
    ),
  );
  if (side === "maia" && manifest.maia.runtimeRootOverride !== undefined) {
    environment.MAIA_CLI_TEST_MODE = "1";
    environment.MAIA_CLI_TEST_RUNTIME_ROOT = manifest.maia.runtimeRootOverride;
  }
  return environment;
};

/** @param {string | null | undefined} environment */
const orcaEnvironmentArguments = (environment) =>
  environment === null || environment === undefined
    ? []
    : ["--environment", environment];

/**
 * @param {{
 *   readonly manifest: FixtureManifest;
 *   readonly maiaExecutable: string;
 *   readonly orcaExecutable: string;
 *   readonly root: string;
 * }} input
 */
/** @returns {FrozenArgv} */
/**
 * @param {{
 *   readonly maiaExecutable: string;
 *   readonly manifest: FixtureManifest;
 *   readonly orcaExecutable: string;
 *   readonly root: string;
 * }} input
 * @returns {FrozenArgv}
 */
const freezeExecuteArgv = (input) => {
  const orcaFlags = orcaEnvironmentArguments(input.manifest.orca.environment);
  return {
    c1: {
      maia: ["status", "--json"],
      orca: ["status", "--json", ...orcaFlags],
    },
    c2: {
      maia: ["project", "list", "--limit", "3", "--json"],
      orca: ["project", "list", "--json", ...orcaFlags],
    },
    c3: {
      maia: ["project", "show", input.manifest.show.maiaProjectId, "--json"],
      orca: [
        "repo",
        "show",
        "--repo",
        input.manifest.show.orcaRepoSelector,
        "--json",
        ...orcaFlags,
      ],
    },
  };
};

/**
 * @param {SpawnResult} result
 * @returns {SpawnResult & {
 *   captureTruncated: boolean;
 *   cliProcesses: number;
 *   descendantLeak: boolean;
 *   descendantProcesses: number;
 *   elapsedMs: number;
 *   stderr: string;
 *   stdout: string;
 *   timedOut: boolean;
 * }}
 */
const normalizeSpawnResult = (result) => ({
  captureTruncated: result.captureTruncated === true,
  cliProcesses: result.cliProcesses ?? 1,
  descendantLeak: result.descendantLeak === true,
  descendantProcesses: result.descendantProcesses ?? 0,
  elapsedMs: result.elapsedMs ?? 0,
  exitCode: result.exitCode,
  signal: result.signal,
  stderr: result.stderr ?? "",
  stdout: result.stdout ?? "",
  timedOut: result.timedOut === true,
});

/**
 * @param {string} pairId
 * @param {"maia" | "orca"} side
 * @param {string} stdout
 */
const layerProjection = (pairId, side, stdout) => {
  const layerA = normalizeLayerAPrime(side, stdout);
  const parsed = parseJsonEncoding(stdout);
  const layerB =
    parsed.encoding === "json"
      ? extractLayerB(pairId, side, parsed.value)
      : { fields: {}, layerBOk: false, reason: "parse_failure" };
  return {
    layerA: {
      bytes: layerA.bytes,
      encoding: /** @type {"json" | "text"} */ (layerA.encoding),
      prettyPrinted: layerA.prettyPrinted,
    },
    layerB,
  };
};

/**
 * @param {{
 *   readonly index: number;
 *   readonly pairId: string;
 *   readonly result: NormalizedSpawn;
 *   readonly side: "maia" | "orca";
 * }} input
 * @returns {MeasuredSample}
 */
/**
 * @param {{
 *   readonly index: number;
 *   readonly layerA: { bytes: number; encoding: "json" | "text"; prettyPrinted: boolean };
 *   readonly layerB: { fields: unknown; layerBOk: boolean };
 *   readonly result: NormalizedSpawn;
 *   readonly side: "maia" | "orca";
 *   readonly stderrBuffer: Buffer;
 *   readonly stdoutBuffer: Buffer;
 * }} input
 */
const measuredSampleLayers = (input) => ({
  layerAPrimeBytes: input.layerA.bytes,
  layerAPrimeEncoding: input.layerA.encoding,
  layerBBytes: Buffer.byteLength(
    compactStableJson(input.layerB.fields),
    "utf8",
  ),
  layerBOk: input.layerB.layerBOk,
  prettyPrinted: input.layerA.prettyPrinted,
});

/**
 * @param {{
 *   readonly index: number;
 *   readonly layerA: { bytes: number; encoding: "json" | "text"; prettyPrinted: boolean };
 *   readonly layerB: { fields: unknown; layerBOk: boolean };
 *   readonly result: NormalizedSpawn;
 *   readonly side: "maia" | "orca";
 *   readonly stderrBuffer: Buffer;
 *   readonly stdoutBuffer: Buffer;
 * }} input
 * @returns {MeasuredSample}
 */
const measuredSampleRecord = (input) => ({
  approximateTokens: approximateTokens(
    input.stdoutBuffer.length + input.stderrBuffer.length,
  ),
  captureTruncated: input.result.captureTruncated,
  cliProcesses: 1,
  cpuTimeMs: notCollected,
  descendantProcesses: input.result.descendantProcesses,
  elapsedMs: input.result.elapsedMs,
  exitCode: input.result.exitCode,
  handles: notCollected,
  index: input.index,
  ipcRoundTrips: 1,
  ...measuredSampleLayers(input),
  outputBytes: input.stdoutBuffer.length + input.stderrBuffer.length,
  peakRssBytes: notCollected,
  side: input.side,
  signal: input.result.signal,
  stderrBytes: input.stderrBuffer.length,
  stderrSha256: sha256Bytes(input.stderrBuffer),
  stdoutBytes: input.stdoutBuffer.length,
  stdoutSha256: sha256Bytes(input.stdoutBuffer),
  timedOut: input.result.timedOut,
});

/**
 * @param {{
 *   readonly index: number;
 *   readonly pairId: string;
 *   readonly result: NormalizedSpawn;
 *   readonly side: "maia" | "orca";
 * }} input
 */
const buildMeasuredSample = (input) => {
  const stdoutBuffer = Buffer.from(input.result.stdout, "utf8");
  const stderrBuffer = Buffer.from(input.result.stderr, "utf8");
  const { layerA, layerB } = layerProjection(
    input.pairId,
    input.side,
    input.result.stdout,
  );
  return measuredSampleRecord({
    index: input.index,
    layerA,
    layerB,
    result: input.result,
    side: input.side,
    stderrBuffer,
    stdoutBuffer,
  });
};

/** @param {unknown} value */
const readOkFlag = (value) => {
  const ok = asRecord(value)?.ok;
  return typeof ok === "boolean" ? ok : undefined;
};

/** @param {unknown} value */
const parseExpectedJson = (value) => {
  if (typeof value !== "string") return;
  const parsed = parseJsonEncoding(value);
  return parsed.encoding === "json" ? parsed.value : undefined;
};

/** @param {unknown} value @param {string} listKey */
const readListIds = (value, listKey) => {
  const result = asRecord(asRecord(value)?.result);
  const items = result?.[listKey];
  if (!Array.isArray(items)) return;
  return items.map((item) => readString(item, "id"));
};

/** @param {readonly (string | undefined)[]} left @param {readonly string[]} right */
const sameIdSet = (left, right) => {
  if (left.length !== right.length || left.includes(undefined)) return false;
  const expected = new Set(right);
  const observed = new Set(/** @type {readonly string[]} */ (left));
  return (
    expected.size === right.length &&
    observed.size === left.length &&
    [...expected].every((id) => observed.has(id))
  );
};

/**
 * @param {NormalizedSpawn} result
 * @param {string} pairId
 * @param {"maia" | "orca"} side
 */
const classifySpawnFailure = (result, pairId, side) => {
  if (result.timedOut) return "sample_timeout";
  if (result.captureTruncated) return "capture_truncated";
  if (result.descendantLeak) return "descendant_leak";
  if (result.exitCode !== 0 || result.signal !== undefined) {
    return "sample_nonzero_exit";
  }
  const parsed = parseExpectedJson(result.stdout);
  if (parsed === undefined) return "parse_failure";
  if (!extractLayerB(pairId, side, parsed).layerBOk) {
    return "layer_b_incomplete";
  }
  if (pairId === "E1" && side === "maia" && readOkFlag(parsed) !== true) {
    return "sample_nonzero_exit";
  }
};

/** @param {WorkflowRecord} workflow @param {CaseCatalog} catalog @param {string} reason */
const classifiedExecuteCase = (workflow, catalog, reason) => ({
  declaredDifferences: workflow.pairIds.flatMap(
    (pairId) =>
      catalog.pairs.find((entry) => entry.id === pairId)?.declaredDifferences ??
      [],
  ),
  eligible25Percent: workflow.eligible25Percent,
  equivalence: workflow.equivalence,
  fixture: workflow.fixture,
  id: workflow.id,
  meets25PercentBytes: false,
  ...(workflow.nonComparedReferences === undefined
    ? {}
    : { nonComparedReferences: workflow.nonComparedReferences }),
  outcome: workflow.outcome,
  pairIds: workflow.pairIds,
  reason,
  sequenceIndex: workflow.sequenceIndex,
});

/**
 * @param {RunnerOptions} options
 * @param {string} reason
 */
const compactExecuteFailure = (options, reason) =>
  executeFailure(reason, options.nodeRuntime ?? process.version);

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly identity: RunIdentity;
 *   readonly reason: string;
 *   readonly root: string;
 * }} input
 */
const failedExecuteVerdict = {
  c0: "baseline",
  c1: "fail",
  c2: "fail",
  c3: "fail",
  c4: "fail",
  overall: "fail",
};

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly identity: RunIdentity;
 *   readonly reason: string;
 *   readonly root: string;
 * }} input
 */
const failedExecuteReport = (input) => {
  const cases = input.catalog.workflowCases
    .toSorted((left, right) => left.sequenceIndex - right.sequenceIndex)
    .map((workflow) =>
      classifiedExecuteCase(
        workflow,
        input.catalog,
        workflow.id === "C0" ? "baseline" : input.reason,
      ),
    );
  return decodeExecuteReport({
    benchmarkVersion: BENCHMARK_VERSION,
    capturedAt: new Date().toISOString(),
    cases,
    claim: "No performance win is claimed.",
    identity: input.identity,
    methodology,
    mode: "execute",
    reason: input.reason,
    schemaVersion: SCHEMA_VERSION,
    verdict: failedExecuteVerdict,
    winClaim: false,
  });
};

/**
 * @param {{
 *   readonly identity: RunIdentity;
 *   readonly orcaAppVersion?: RunIdentity["orca"]["appVersion"];
 *   readonly fixture?: RunIdentity["fixture"];
 * }} input
 */
const identityWithExecuteFacts = (input) => {
  const next = {
    ...input.identity,
    ...(input.fixture === undefined ? {} : { fixture: input.fixture }),
    orca: {
      ...input.identity.orca,
      ...(input.orcaAppVersion === undefined
        ? {}
        : { appVersion: input.orcaAppVersion }),
    },
  };
  return decodeIdentity({
    ...next,
    completeness: classifyIdentityCompleteness({
      ...next,
      completeness: "diagnostic",
    }),
  });
};

/** @param {string} reason */
const isCompactExecuteReason = (reason) =>
  reason === "artifact_missing" ||
  reason === "artifact_not_regular" ||
  reason === "fixture_required" ||
  reason === "node_runtime_unsupported" ||
  reason === "orca_cli_not_on_path" ||
  reason === "platform_unsupported";

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly identity?: RunIdentity;
 *   readonly options: RunnerOptions;
 *   readonly reason: string;
 *   readonly root: string;
 * }} input
 */
const executeClosed = (input) =>
  input.identity === undefined || isCompactExecuteReason(input.reason)
    ? compactExecuteFailure(input.options, input.reason)
    : failedExecuteReport({
        catalog: input.catalog,
        identity: input.identity,
        reason: input.reason,
        root: input.root,
      });

/** @param {string} root */
const builtArtifactPaths = (root) => ({
  cli: resolve(root, "apps/cli/dist/bin/maia.mjs"),
  node: resolve(root, "services/node/dist/bin/maia-node.mjs"),
});

/**
 * @param {string} root
 * @param {boolean} injected
 */
const preflightArtifacts = (root, injected) => {
  if (injected) return;
  const paths = builtArtifactPaths(root);
  const cli = observeFileIdentity(paths.cli);
  const node = observeFileIdentity(paths.node);
  if (cli.status !== "observed") {
    throw new Error(cli.reason ?? "artifact_missing");
  }
  if (node.status !== "observed") {
    throw new Error(node.reason ?? "artifact_missing");
  }
  const orca = observeOrcaCliIdentity();
  if (orca.status !== "observed") {
    throw new Error(orca.reason ?? "orca_cli_not_on_path");
  }
};

/** @param {string} [located] */
const resolveOrcaExecutable = (located) => {
  const found = located ?? resolveExecutable("orca");
  if (found === undefined) throw new Error("orca_cli_not_on_path");
  return realpathSync(found);
};

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly fixturePath?: string;
 *   readonly injected: boolean;
 *   readonly nodeRuntime: string;
 *   readonly options: RunnerOptions;
 *   readonly platform: string;
 *   readonly root: string;
 * }} input
 * @param {string} reason
 */
const closedPrepare = (input, reason) => ({
  closed: executeClosed({ ...input, reason }),
});

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly fixturePath: string;
 *   readonly injected: boolean;
 *   readonly nodeRuntime: string;
 *   readonly options: RunnerOptions;
 *   readonly platform: string;
 *   readonly root: string;
 * }} input
 */
const loadPreparedFixture = (input) => {
  try {
    const manifest = loadEquivalentTokenFixture(input.fixturePath, input.root);
    return { digest: digestEquivalentTokenFixture(manifest), manifest };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "fixture_invalid";
    return closedPrepare(input, reason);
  }
};

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly fixturePath?: string;
 *   readonly injected: boolean;
 *   readonly nodeRuntime: string;
 *   readonly options: RunnerOptions;
 *   readonly platform: string;
 *   readonly root: string;
 * }} input
 */
const prepareExecute = (input) => {
  if (input.platform === "win32") {
    return closedPrepare(input, "platform_unsupported");
  }
  if (readPinnedNodeVersion(input.root) !== "24.22.1") {
    throw new Error("The repository Node pin is not 24.22.1.");
  }
  if (input.nodeRuntime !== REQUIRED_NODE_VERSION) {
    return closedPrepare(input, "node_runtime_unsupported");
  }
  if (input.fixturePath === undefined) {
    return closedPrepare(input, "fixture_required");
  }
  try {
    preflightArtifacts(input.root, input.injected);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "artifact_missing";
    return closedPrepare(input, reason);
  }
  return loadPreparedFixture({ ...input, fixturePath: input.fixturePath });
};

/**
 * @param {{
 *   readonly argv: readonly string[];
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly env: Readonly<NodeJS.ProcessEnv>;
 *   readonly pairId: string;
 *   readonly purpose: SpawnRequest["purpose"];
 *   readonly side: "maia" | "orca";
 *   readonly spawnSample: SpawnSample;
 * }} input
 */
const runSpawn = async (input) =>
  normalizeSpawnResult(
    await Promise.resolve(
      input.spawnSample({
        argv: input.argv,
        command: input.command,
        cwd: input.cwd,
        env: input.env,
        pairId: input.pairId,
        purpose: input.purpose,
        side: input.side,
      }),
    ),
  );

/**
 * @param {{
 *   readonly argv: readonly string[];
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly env: Readonly<NodeJS.ProcessEnv>;
 *   readonly pairId: string;
 *   readonly side: "maia" | "orca";
 *   readonly spawnSample: SpawnSample;
 * }} input
 */
const runPreflightCommand = async (input) =>
  runSpawn({ ...input, purpose: "preflight" });

/**
 * @param {{
 *   readonly pairId: string;
 *   readonly parseFailedReason: string;
 *   readonly result: NormalizedSpawn;
 *   readonly side: "maia" | "orca";
 *   readonly unavailableReason: string;
 * }} input
 */
const classifyStatusPreflight = (input) => {
  if (input.result.timedOut || input.result.captureTruncated) {
    return input.unavailableReason;
  }
  if (input.result.descendantLeak || input.result.exitCode !== 0) {
    return input.unavailableReason;
  }
  const parsed = parseExpectedJson(input.result.stdout);
  if (parsed === undefined) return input.parseFailedReason;
  if (!extractLayerB(input.pairId, input.side, parsed).layerBOk) {
    return "layer_b_incomplete";
  }
  return { parsed };
};

/**
 * @param {{
 *   readonly argvByCase: FrozenArgv;
 *   readonly catalog: CaseCatalog;
 *   readonly digest: string;
 *   readonly identity: RunIdentity;
 *   readonly maiaCommand: string;
 *   readonly maiaPrefix: readonly string[];
 *   readonly manifest: FixtureManifest;
 *   readonly orcaCommand: string;
 *   readonly options: RunnerOptions;
 *   readonly root: string;
 *   readonly spawnSample: SpawnSample;
 * }} input
 */
/**
 * @param {{
 *   readonly argv: readonly string[];
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly environment: Readonly<NodeJS.ProcessEnv>;
 *   readonly pairId: string;
 *   readonly side: "maia" | "orca";
 *   readonly spawnSample: SpawnSample;
 * }} input
 */
const probePreflight = (input) =>
  runPreflightCommand({
    argv: input.argv,
    command: input.command,
    cwd: input.cwd,
    env: input.environment,
    pairId: input.pairId,
    side: input.side,
    spawnSample: input.spawnSample,
  });

/** @param {unknown} parsed */
const inspectOrcaRuntime = (parsed) => {
  const runtime = asRecord(asRecord(parsed)?.result)?.runtime;
  return {
    appVersion: readString(runtime, "appVersion"),
    reachable: asRecord(runtime)?.reachable,
    state: readString(runtime, "state"),
  };
};

/** @param {unknown} parsed */
const orcaStatusReason = (parsed) => {
  const runtime = inspectOrcaRuntime(parsed);
  if (runtime.reachable !== true || runtime.state !== "ready") {
    return "orca_runtime_unavailable";
  }
  if (runtime.appVersion !== REQUIRED_ORCA_APP_VERSION) {
    return "orca_version_mismatch";
  }
};

/**
 * @param {NormalizedSpawn} result
 * @param {"maia" | "orca"} side
 * @param {readonly string[]} expectedIds
 */
const classifyListPreflight = (result, side, expectedIds) => {
  const failed =
    side === "maia"
      ? "maia_list_preflight_failed"
      : "orca_list_preflight_failed";
  const parsed = parseExpectedJson(result.stdout);
  const ids = readListIds(parsed, side === "maia" ? "items" : "projects");
  if (result.exitCode !== 0 || parsed === undefined || ids === undefined) {
    return failed;
  }
  if (ids.length !== REQUIRED_FIXTURE_PROJECT_COUNT) {
    return "fixture_cardinality_mismatch";
  }
  if (!sameIdSet(ids, expectedIds)) return "fixture_identity_mismatch";
  if (!extractLayerB("E2", side, parsed).layerBOk) return "layer_b_incomplete";
};

/** @param {ExecutePreflightInput} input */
const runExecutePreflight = async (input) => {
  const maiaEnvironment = childProcessEnvironment(input.manifest, "maia");
  const orcaEnvironment = childProcessEnvironment(input.manifest, "orca");
  const maiaStatus = await probePreflight({
    argv: [...input.maiaPrefix, ...input.argvByCase.c1.maia],
    command: input.maiaCommand,
    cwd: input.root,
    environment: maiaEnvironment,
    pairId: "E1",
    side: "maia",
    spawnSample: input.spawnSample,
  });
  const maiaStatusCheck = classifyStatusPreflight({
    pairId: "E1",
    parseFailedReason: "maia_node_unavailable",
    result: maiaStatus,
    side: "maia",
    unavailableReason: "maia_node_unavailable",
  });
  if (typeof maiaStatusCheck === "string") return { reason: maiaStatusCheck };
  if (input.interrupted()) return { reason: "runner_interrupted" };
  if (readOkFlag(maiaStatusCheck.parsed) !== true) {
    return { reason: "maia_node_unavailable" };
  }
  return continueOrcaPreflight({
    input,
    maiaEnvironment,
    orcaEnvironment,
  });
};

/**
 * @param {{
 *   readonly input: ExecutePreflightInput;
 *   readonly maiaEnvironment: Readonly<NodeJS.ProcessEnv>;
 *   readonly orcaEnvironment: Readonly<NodeJS.ProcessEnv>;
 * }} state
 */
const continueOrcaPreflight = async (state) => {
  if (state.input.interrupted()) return { reason: "runner_interrupted" };
  const orcaStatus = await probePreflight({
    argv: state.input.argvByCase.c1.orca,
    command: state.input.orcaCommand,
    cwd: state.input.root,
    environment: state.orcaEnvironment,
    pairId: "E1",
    side: "orca",
    spawnSample: state.input.spawnSample,
  });
  const orcaStatusCheck = classifyStatusPreflight({
    pairId: "E1",
    parseFailedReason: "orca_runtime_unavailable",
    result: orcaStatus,
    side: "orca",
    unavailableReason: "orca_runtime_unavailable",
  });
  if (typeof orcaStatusCheck === "string") return { reason: orcaStatusCheck };
  if (state.input.interrupted()) return { reason: "runner_interrupted" };
  const versionReason = orcaStatusReason(orcaStatusCheck.parsed);
  if (versionReason !== undefined) return { reason: versionReason };
  return continueListPreflight({
    appVersion: inspectOrcaRuntime(orcaStatusCheck.parsed).appVersion ?? "",
    input: state.input,
    maiaEnvironment: state.maiaEnvironment,
    orcaEnvironment: state.orcaEnvironment,
  });
};

/**
 * @param {{
 *   readonly appVersion: string;
 *   readonly input: ExecutePreflightInput;
 *   readonly maiaEnvironment: Readonly<NodeJS.ProcessEnv>;
 *   readonly orcaEnvironment: Readonly<NodeJS.ProcessEnv>;
 * }} state
 */
/**
 * @param {{
 *   readonly environment: Readonly<NodeJS.ProcessEnv>;
 *   readonly expectedIds: readonly string[];
 *   readonly input: ExecutePreflightInput;
 *   readonly side: "maia" | "orca";
 * }} input
 */
const probeListSide = async (input) => {
  if (input.input.interrupted()) return "runner_interrupted";
  const argv =
    input.side === "maia"
      ? [...input.input.maiaPrefix, ...input.input.argvByCase.c2.maia]
      : input.input.argvByCase.c2.orca;
  const result = await probePreflight({
    argv,
    command:
      input.side === "maia" ? input.input.maiaCommand : input.input.orcaCommand,
    cwd: input.input.root,
    environment: input.environment,
    pairId: "E2",
    side: input.side,
    spawnSample: input.input.spawnSample,
  });
  return classifyListPreflight(result, input.side, input.expectedIds);
};

/**
 * @param {{
 *   readonly appVersion: string;
 *   readonly input: ExecutePreflightInput;
 *   readonly maiaEnvironment: Readonly<NodeJS.ProcessEnv>;
 *   readonly orcaEnvironment: Readonly<NodeJS.ProcessEnv>;
 * }} state
 */
const continueListPreflight = async (state) => {
  const maiaListReason = await probeListSide({
    environment: state.maiaEnvironment,
    expectedIds: state.input.manifest.projects.map(
      (project) => project.maiaProjectId,
    ),
    input: state.input,
    side: "maia",
  });
  if (maiaListReason !== undefined) return { reason: maiaListReason };
  const orcaListReason = await probeListSide({
    environment: state.orcaEnvironment,
    expectedIds: state.input.manifest.projects.map(
      (project) => project.orcaProjectId,
    ),
    input: state.input,
    side: "orca",
  });
  if (orcaListReason !== undefined) return { reason: orcaListReason };
  return { identity: observedFixtureIdentity(state) };
};

/**
 * @param {{
 *   readonly appVersion: string;
 *   readonly input: ExecutePreflightInput;
 * }} state
 */
const observedFixtureIdentity = (state) =>
  identityWithExecuteFacts({
    fixture: {
      digest: state.input.digest,
      id: state.input.manifest.id,
      status: "observed",
    },
    identity: state.input.identity,
    orcaAppVersion: { status: "observed", value: state.appVersion },
  });

/** @param {string} pairId @param {"maia" | "orca"} side @param {NormalizedSpawn} result */
const readPairListCount = (pairId, side, result) => {
  if (pairId !== "E2") return;
  const parsed = parseExpectedJson(result.stdout);
  if (parsed === undefined) return;
  return readListIds(parsed, side === "maia" ? "items" : "projects")?.length;
};

/** @param {readonly (number | undefined)[]} counts */
const listCountIsExactFixture = (counts) =>
  counts.length === QUALIFICATION_RUNS &&
  counts.every((count) => count === REQUIRED_FIXTURE_PROJECT_COUNT);

/**
 * @param {{
 *   readonly argv: readonly string[];
 *   readonly command: string;
 *   readonly cwd: string;
 *   readonly env: Readonly<NodeJS.ProcessEnv>;
 *   readonly interrupted: () => boolean;
 *   readonly pairId: string;
 *   readonly side: "maia" | "orca";
 *   readonly spawnSample: SpawnSample;
 * }} input
 */
/** @param {TimedSideInput} input */
const runOneWarmup = async (input) => {
  if (input.interrupted()) return "runner_interrupted";
  const result = await runSpawn({ ...input, purpose: "warmup" });
  if (input.interrupted()) return "runner_interrupted";
  return classifySpawnFailure(result, input.pairId, input.side);
};

/** @param {TimedSideInput} input @param {number} remaining */
const runWarmups = async (input, remaining) => {
  if (remaining === 0) return;
  const failure = await runOneWarmup(input);
  if (failure !== undefined) return failure;
  return runWarmups(input, remaining - 1);
};

/**
 * @param {{
 *   readonly index: number;
 *   readonly input: {
 *     readonly argv: readonly string[];
 *     readonly command: string;
 *     readonly cwd: string;
 *     readonly env: Readonly<NodeJS.ProcessEnv>;
 *     readonly interrupted: () => boolean;
 *     readonly pairId: string;
 *     readonly side: "maia" | "orca";
 *     readonly spawnSample: SpawnSample;
 *   };
 *   readonly listCounts: readonly (number | undefined)[];
 *   readonly samples: readonly MeasuredSample[];
 * }} state
 * @returns {Promise<TimedSideResult> | TimedSideResult}
 */
const runSamples = (state) => {
  if (state.index === QUALIFICATION_RUNS) {
    return state.samples.length === QUALIFICATION_RUNS
      ? { listCounts: state.listCounts, samples: state.samples }
      : {
          listCounts: state.listCounts,
          reason: "qualification_sample_count",
          samples: state.samples,
        };
  }
  if (state.input.interrupted()) {
    return {
      listCounts: state.listCounts,
      reason: "runner_interrupted",
      samples: state.samples,
    };
  }
  return continueSample(state);
};

/**
 * @param {{
 *   readonly listCounts: readonly (number | undefined)[];
 *   readonly samples: readonly MeasuredSample[];
 * }} state
 * @param {MeasuredSample} sample
 * @param {string} reason
 */
const endedSample = (state, sample, reason) => ({
  listCounts: state.listCounts,
  reason,
  samples: [...state.samples, sample],
});

/**
 * @param {{
 *   readonly index: number;
 *   readonly input: {
 *     readonly argv: readonly string[];
 *     readonly command: string;
 *     readonly cwd: string;
 *     readonly env: Readonly<NodeJS.ProcessEnv>;
 *     readonly interrupted: () => boolean;
 *     readonly pairId: string;
 *     readonly side: "maia" | "orca";
 *     readonly spawnSample: SpawnSample;
 *   };
 *   readonly listCounts: readonly (number | undefined)[];
 *   readonly samples: readonly MeasuredSample[];
 * }} state
 */
const continueSample = async (state) => {
  const result = await runSpawn({ ...state.input, purpose: "sample" });
  const sample = buildMeasuredSample({
    index: state.index,
    pairId: state.input.pairId,
    result,
    side: state.input.side,
  });
  if (state.input.interrupted()) {
    return endedSample(state, sample, "runner_interrupted");
  }
  const failure = classifySpawnFailure(
    result,
    state.input.pairId,
    state.input.side,
  );
  if (failure !== undefined) {
    return endedSample(state, sample, failure);
  }
  return runSamples({
    index: state.index + 1,
    input: state.input,
    listCounts: [
      ...state.listCounts,
      readPairListCount(state.input.pairId, state.input.side, result),
    ],
    samples: [...state.samples, sample],
  });
};

/** @param {TimedSideInput} input @returns {Promise<TimedSideResult>} */
const runTimedSide = async (input) => {
  const warmupFailure = await runWarmups(input, QUALIFICATION_WARMUPS);
  if (warmupFailure !== undefined) {
    return { listCounts: [], reason: warmupFailure, samples: [] };
  }
  return runSamples({
    index: 0,
    input,
    listCounts: [],
    samples: [],
  });
};

/** @param {readonly MeasuredSample[]} samples */
const stdoutBytesFrom = (samples) =>
  samples.map((sample) => sample.stdoutBytes);

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly fixtureCardinalityOk: boolean;
 *   readonly maiaSamples: readonly MeasuredSample[];
 *   readonly manifest: FixtureManifest;
 *   readonly orcaSamples: readonly MeasuredSample[];
 *   readonly reason: string;
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const measuredExecuteCase = (input) => {
  const samples = [...input.maiaSamples, ...input.orcaSamples];
  const gate = evaluateByteGate({
    equivalence: input.workflow.equivalence,
    fixtureCardinalityOk: input.fixtureCardinalityOk,
    layerBOk: samples.every((sample) => sample.layerBOk),
    maiaStdoutBytes: stdoutBytesFrom(input.maiaSamples),
    orcaStdoutBytes: stdoutBytesFrom(input.orcaSamples),
  });
  return {
    ...classifiedExecuteCase(input.workflow, input.catalog, input.reason),
    fixtureCardinalityOk: input.fixtureCardinalityOk,
    meets25PercentBytes: gate.meets25PercentBytes,
    reason: input.reason,
    samples,
  };
};

/** @param {{ readonly reason?: string; readonly samples?: readonly MeasuredSample[] }} entry @param {"maia" | "orca"} side */
const sideSamples = (entry, side) =>
  entry.samples?.filter((sample) => sample.side === side) ?? [];

/** @param {{ readonly field: "elapsedMs" | "stdoutBytes"; readonly first: readonly MeasuredSample[]; readonly second: readonly MeasuredSample[]; readonly third: readonly MeasuredSample[] }} input */
const sumSampleField = (input) =>
  input.first.map(
    (sample, index) =>
      sample[input.field] +
      (input.second[index]?.[input.field] ?? 0) +
      (input.third[index]?.[input.field] ?? 0),
  );

/** @param {{ readonly reason: string; readonly samples?: readonly MeasuredSample[] }} first @param {{ readonly reason: string; readonly samples?: readonly MeasuredSample[] }} second @param {{ readonly reason: string; readonly samples?: readonly MeasuredSample[] }} third */
const rollupSidesReady = (first, second, third) =>
  [first, second, third].every((entry) => entry.reason === "measured") &&
  [first, second, third].every(
    (entry) =>
      sideSamples(entry, "maia").length === QUALIFICATION_RUNS &&
      sideSamples(entry, "orca").length === QUALIFICATION_RUNS,
  );

/**
 * @param {{
 *   readonly c1: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c2: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c3: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly catalog: CaseCatalog;
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
/**
 * @param {{
 *   readonly c1: { readonly reason?: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c2: { readonly reason?: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c3: { readonly reason?: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly field: "elapsedMs" | "stdoutBytes";
 *   readonly side: "maia" | "orca";
 * }} input
 */
const rollupField = (input) =>
  sumSampleField({
    field: input.field,
    first: sideSamples(input.c1, input.side),
    second: sideSamples(input.c2, input.side),
    third: sideSamples(input.c3, input.side),
  });

/**
 * @param {{
 *   readonly c1: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c2: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c3: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly catalog: CaseCatalog;
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const rollupSums = (input) => ({
  maiaStdoutBytes: rollupField({
    ...input,
    field: "stdoutBytes",
    side: "maia",
  }),
  maiaWorkflowMs: rollupField({ ...input, field: "elapsedMs", side: "maia" }),
  orcaStdoutBytes: rollupField({
    ...input,
    field: "stdoutBytes",
    side: "orca",
  }),
  orcaWorkflowMs: rollupField({ ...input, field: "elapsedMs", side: "orca" }),
});

/**
 * @param {{
 *   readonly fixtureCardinalityOk?: boolean;
 *   readonly reason: string;
 *   readonly samples?: readonly MeasuredSample[];
 * }} first
 * @param {{
 *   readonly fixtureCardinalityOk?: boolean;
 *   readonly reason: string;
 *   readonly samples?: readonly MeasuredSample[];
 * }} second
 * @param {{
 *   readonly fixtureCardinalityOk?: boolean;
 *   readonly reason: string;
 *   readonly samples?: readonly MeasuredSample[];
 * }} third
 */
const liveRollupCardinalityOk = (first, second, third) =>
  [first, second, third].every((entry) => entry.fixtureCardinalityOk === true);

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly workflow: WorkflowRecord;
 * }} input
 * @param {boolean} fixtureCardinalityOk
 */
const failedC4Rollup = (input, fixtureCardinalityOk) => ({
  ...classifiedExecuteCase(input.workflow, input.catalog, "fail"),
  fixtureCardinalityOk,
  meets15PercentLatency: false,
  meets25PercentBytes: false,
});

/**
 * @param {{
 *   readonly c1: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly c2: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly c3: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly catalog: CaseCatalog;
 *   readonly workflow: WorkflowRecord;
 * }} input
 * @param {boolean} fixtureCardinalityOk
 */
const measuredC4Rollup = (input, fixtureCardinalityOk) => {
  const sums = rollupSums(input);
  const maia = summarizeQualificationSamples(sums.maiaWorkflowMs);
  const orca = summarizeQualificationSamples(sums.orcaWorkflowMs);
  return {
    ...classifiedExecuteCase(input.workflow, input.catalog, "measured"),
    ...sums,
    fixtureCardinalityOk,
    meets15PercentLatency: orca.p95 > 0 && maia.p95 <= 0.85 * orca.p95,
    meets25PercentBytes: evaluateByteGate({
      equivalence: input.workflow.equivalence,
      fixtureCardinalityOk,
      layerBOk: true,
      maiaStdoutBytes: sums.maiaStdoutBytes,
      orcaStdoutBytes: sums.orcaStdoutBytes,
    }).meets25PercentBytes,
    reason: "measured",
  };
};

/**
 * @param {{
 *   readonly c1: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly c2: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly c3: {
 *     readonly fixtureCardinalityOk?: boolean;
 *     readonly reason: string;
 *     readonly samples?: readonly MeasuredSample[];
 *   };
 *   readonly catalog: CaseCatalog;
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const rollupC4 = (input) => {
  const fixtureCardinalityOk = liveRollupCardinalityOk(
    input.c1,
    input.c2,
    input.c3,
  );
  return rollupSidesReady(input.c1, input.c2, input.c3)
    ? measuredC4Rollup(input, fixtureCardinalityOk)
    : failedC4Rollup(input, fixtureCardinalityOk);
};

/** @param {string} reason */
const caseVerdict = (reason) => {
  if (reason === "measured") return "measured";
  if (reason === "skipped") return "skipped";
  return "fail";
};

/** @param {{ readonly interrupted: boolean; readonly reasons: readonly string[] }} input */
const firstUnmeasuredReason = (input) => {
  if (input.interrupted) return "runner_interrupted";
  return input.reasons.find((reason) => reason !== "measured");
};

/**
 * @param {{
 *   readonly argvByCase: FrozenArgv;
 *   readonly catalog: CaseCatalog;
 *   readonly interrupted: () => boolean;
 *   readonly maiaCommand: string;
 *   readonly maiaPrefix: readonly string[];
 *   readonly manifest: FixtureManifest;
 *   readonly orcaCommand: string;
 *   readonly pairId: string;
 *   readonly root: string;
 *   readonly spawnSample: SpawnSample;
 *   readonly step: "c1" | "c2" | "c3";
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const measureWorkflowCase = async (input) => {
  const argv = input.argvByCase[input.step];
  const maia = await runTimedSide({
    argv: [...input.maiaPrefix, ...argv.maia],
    command: input.maiaCommand,
    cwd: input.root,
    env: childProcessEnvironment(input.manifest, "maia"),
    interrupted: input.interrupted,
    pairId: input.pairId,
    side: "maia",
    spawnSample: input.spawnSample,
  });
  if (maia.reason !== undefined) {
    return measuredExecuteCase({
      catalog: input.catalog,
      fixtureCardinalityOk: false,
      maiaSamples: maia.samples,
      manifest: input.manifest,
      orcaSamples: [],
      reason: maia.reason,
      workflow: input.workflow,
    });
  }
  return measureOrcaSide({ ...input, argv, maia });
};

/**
 * @param {{
 *   readonly argv: { readonly maia: readonly string[]; readonly orca: readonly string[] };
 *   readonly catalog: CaseCatalog;
 *   readonly interrupted: () => boolean;
 *   readonly maia: TimedSideResult;
 *   readonly manifest: FixtureManifest;
 *   readonly orcaCommand: string;
 *   readonly pairId: string;
 *   readonly root: string;
 *   readonly spawnSample: SpawnSample;
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const measureOrcaSide = async (input) => {
  const orca = await runTimedSide({
    argv: input.argv.orca,
    command: input.orcaCommand,
    cwd: input.root,
    env: childProcessEnvironment(input.manifest, "orca"),
    interrupted: input.interrupted,
    pairId: input.pairId,
    side: "orca",
    spawnSample: input.spawnSample,
  });
  const fixtureCardinalityOk =
    input.pairId === "E2"
      ? listCountIsExactFixture(input.maia.listCounts) &&
        listCountIsExactFixture(orca.listCounts)
      : orca.reason === undefined;
  return measuredExecuteCase({
    catalog: input.catalog,
    fixtureCardinalityOk,
    maiaSamples: input.maia.samples,
    manifest: input.manifest,
    orcaSamples: orca.samples,
    reason: orca.reason ?? "measured",
    workflow: input.workflow,
  });
};

/** @param {string} reason */
const allMeasured = (reason) => reason === "measured";

/**
 * @param {{
 *   readonly c0: WorkflowRecord;
 *   readonly c1: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c2: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c3: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c4: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly catalog: CaseCatalog;
 *   readonly identity: RunIdentity;
 *   readonly interrupted: boolean;
 * }} input
 */
/**
 * @param {{
 *   readonly c1: { readonly reason: string };
 *   readonly c2: { readonly reason: string };
 *   readonly c3: { readonly reason: string };
 *   readonly c4: { readonly reason: string };
 *   readonly interrupted: boolean;
 * }} input
 */
const executeVerdict = (input) => ({
  c0: "baseline",
  c1: caseVerdict(input.c1.reason),
  c2: caseVerdict(input.c2.reason),
  c3: caseVerdict(input.c3.reason),
  c4: caseVerdict(input.c4.reason),
  overall:
    [input.c1, input.c2, input.c3, input.c4].every((entry) =>
      allMeasured(entry.reason),
    ) && !input.interrupted
      ? "diagnostic"
      : "fail",
});

/**
 * @param {{
 *   readonly c0: WorkflowRecord;
 *   readonly c1: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c2: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c3: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly c4: { readonly reason: string; readonly samples?: readonly MeasuredSample[] };
 *   readonly catalog: CaseCatalog;
 *   readonly identity: RunIdentity;
 *   readonly interrupted: boolean;
 * }} input
 */
const assembleExecuteReport = (input) => {
  const reason = firstUnmeasuredReason({
    interrupted: input.interrupted,
    reasons: [
      input.c1.reason,
      input.c2.reason,
      input.c3.reason,
      input.c4.reason,
    ],
  });
  return decodeExecuteReport({
    benchmarkVersion: BENCHMARK_VERSION,
    capturedAt: new Date().toISOString(),
    cases: [
      classifiedExecuteCase(input.c0, input.catalog, "baseline"),
      input.c1,
      input.c2,
      input.c3,
      input.c4,
    ],
    claim: "No performance win is claimed.",
    identity: input.identity,
    methodology,
    mode: "execute",
    ...(reason === undefined ? {} : { reason }),
    schemaVersion: SCHEMA_VERSION,
    verdict: executeVerdict(input),
    winClaim: false,
  });
};

/** @param {CaseCatalog} catalog @param {string} id */
const findWorkflow = (catalog, id) =>
  catalog.workflowCases.find((entry) => entry.id === id);

/** @param {CaseCatalog} catalog */
const requiredWorkflows = (catalog) => {
  const c0 = findWorkflow(catalog, "C0");
  const c1Workflow = findWorkflow(catalog, "C1");
  const c2Workflow = findWorkflow(catalog, "C2");
  const c3Workflow = findWorkflow(catalog, "C3");
  const c4Workflow = findWorkflow(catalog, "C4");
  if (
    c0 === undefined ||
    c1Workflow === undefined ||
    c2Workflow === undefined ||
    c3Workflow === undefined ||
    c4Workflow === undefined
  ) {
    return;
  }
  return { c0, c1Workflow, c2Workflow, c3Workflow, c4Workflow };
};

/** @param {ExecutePreflightInput & { interrupted: () => boolean }} input */
const runPreparedExecute = async (input) => {
  const preflight = await runExecutePreflight(input);
  const observed = "identity" in preflight ? preflight.identity : undefined;
  if (observed === undefined) {
    return executeClosed({
      catalog: input.catalog,
      identity: input.identity,
      options: input.options,
      reason:
        "reason" in preflight && preflight.reason !== undefined
          ? preflight.reason
          : "maia_node_unavailable",
      root: input.root,
    });
  }
  const identity = observed;
  const workflows = requiredWorkflows(input.catalog);
  if (workflows === undefined) {
    return executeClosed({
      catalog: input.catalog,
      identity,
      options: input.options,
      reason: "fixture_invalid",
      root: input.root,
    });
  }
  return measureAllCases({ ...input, ...workflows, identity });
};

/**
 * @param {ExecutePreflightInput & {
 *   readonly c0: WorkflowRecord;
 *   readonly c1Workflow: WorkflowRecord;
 *   readonly c2Workflow: WorkflowRecord;
 *   readonly c3Workflow: WorkflowRecord;
 *   readonly c4Workflow: WorkflowRecord;
 *   readonly interrupted: () => boolean;
 * }} input
 */
/** @param {ExecutePreflightInput & { interrupted: () => boolean }} input */
const sharedMeasureInput = (input) => ({
  argvByCase: input.argvByCase,
  catalog: input.catalog,
  interrupted: input.interrupted,
  maiaCommand: input.maiaCommand,
  maiaPrefix: input.maiaPrefix,
  manifest: input.manifest,
  orcaCommand: input.orcaCommand,
  root: input.root,
  spawnSample: input.spawnSample,
});

/**
 * @param {ExecutePreflightInput & {
 *   readonly c0: WorkflowRecord;
 *   readonly c1Workflow: WorkflowRecord;
 *   readonly c2Workflow: WorkflowRecord;
 *   readonly c3Workflow: WorkflowRecord;
 *   readonly c4Workflow: WorkflowRecord;
 *   readonly interrupted: () => boolean;
 * }} input
 */
/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly pairId: string;
 *   readonly prior: string;
 *   readonly shared: {
 *     argvByCase: FrozenArgv;
 *     catalog: CaseCatalog;
 *     interrupted: () => boolean;
 *     maiaCommand: string;
 *     maiaPrefix: readonly string[];
 *     manifest: FixtureManifest;
 *     orcaCommand: string;
 *     root: string;
 *     spawnSample: SpawnSample;
 *   };
 *   readonly step: "c1" | "c2" | "c3";
 *   readonly workflow: WorkflowRecord;
 * }} input
 */
const measureIfPriorOk = async (input) => {
  if (input.prior !== "measured") {
    return classifiedExecuteCase(input.workflow, input.catalog, "skipped");
  }
  return measureWorkflowCase({
    ...input.shared,
    pairId: input.pairId,
    step: input.step,
    workflow: input.workflow,
  });
};

/**
 * @param {ExecutePreflightInput & {
 *   readonly c0: WorkflowRecord;
 *   readonly c1Workflow: WorkflowRecord;
 *   readonly c2Workflow: WorkflowRecord;
 *   readonly c3Workflow: WorkflowRecord;
 *   readonly c4Workflow: WorkflowRecord;
 *   readonly interrupted: () => boolean;
 * }} input
 */
/**
 * @param {ExecutePreflightInput & {
 *   readonly c2Workflow: WorkflowRecord;
 *   readonly c3Workflow: WorkflowRecord;
 * }} input
 * @param {{
 *   argvByCase: FrozenArgv;
 *   catalog: CaseCatalog;
 *   interrupted: () => boolean;
 *   maiaCommand: string;
 *   maiaPrefix: readonly string[];
 *   manifest: FixtureManifest;
 *   orcaCommand: string;
 *   root: string;
 *   spawnSample: SpawnSample;
 * }} shared
 * @param {{ readonly reason: string }} c1
 */
const measureC2C3 = async (input, shared, c1) => {
  const c2 = await measureIfPriorOk({
    catalog: input.catalog,
    pairId: "E2",
    prior: c1.reason,
    shared,
    step: "c2",
    workflow: input.c2Workflow,
  });
  const c3 = await measureIfPriorOk({
    catalog: input.catalog,
    pairId: "E3",
    prior: c2.reason,
    shared,
    step: "c3",
    workflow: input.c3Workflow,
  });
  return { c2, c3 };
};

/**
 * @param {ExecutePreflightInput & {
 *   readonly c0: WorkflowRecord;
 *   readonly c1Workflow: WorkflowRecord;
 *   readonly c2Workflow: WorkflowRecord;
 *   readonly c3Workflow: WorkflowRecord;
 *   readonly c4Workflow: WorkflowRecord;
 *   readonly interrupted: () => boolean;
 * }} input
 */
const measureAllCases = async (input) => {
  const shared = sharedMeasureInput(input);
  const c1 = await measureWorkflowCase({
    ...shared,
    pairId: "E1",
    step: "c1",
    workflow: input.c1Workflow,
  });
  const later = await measureC2C3(input, shared, c1);
  return assembleExecuteReport({
    c0: input.c0,
    c1,
    c2: later.c2,
    c3: later.c3,
    c4: rollupC4({
      c1,
      c2: later.c2,
      c3: later.c3,
      catalog: input.catalog,
      workflow: input.c4Workflow,
    }),
    catalog: input.catalog,
    identity: input.identity,
    interrupted: input.interrupted(),
  });
};

/**
 * @param {RunnerOptions} [options]
 */
export const runEquivalentTokenExecute = async (options = {}) => {
  const root = options.root ?? repositoryRoot;
  const catalog = loadEquivalenceCases(root);
  const prepared = prepareExecute({
    catalog,
    fixturePath: options.fixturePath,
    injected: options.spawnSample !== undefined,
    nodeRuntime: options.nodeRuntime ?? process.version,
    options,
    platform: options.platform ?? process.platform,
    root,
  });
  if ("closed" in prepared) return prepared.closed;
  return executeWithSignals({ catalog, options, prepared, root });
};

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly options: RunnerOptions;
 *   readonly prepared: { digest: string; manifest: FixtureManifest };
 *   readonly root: string;
 * }} input
 */
/**
 * @param {{
 *   readonly options: RunnerOptions;
 *   readonly prepared: { digest: string; manifest: FixtureManifest };
 *   readonly root: string;
 * }} input
 */
const observedExecuteIdentity = (input) => {
  const fixture = {
    digest: input.prepared.digest,
    id: input.prepared.manifest.id,
    status: "observed",
  };
  return identityWithExecuteFacts({
    fixture,
    identity:
      input.options.identity ??
      collectRunIdentity({
        fixture,
        referenceClass: input.options.referenceClass,
        root: input.root,
      }),
  });
};

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly options: RunnerOptions;
 *   readonly prepared: { digest: string; manifest: FixtureManifest };
 *   readonly root: string;
 * }} input
 * @param {RunIdentity} identity
 * @param {{
 *   readonly argvByCase: FrozenArgv;
 *   readonly maiaCommand: string;
 *   readonly maiaPrefix: readonly string[];
 *   readonly orcaCommand: string;
 *   readonly spawnSample: SpawnSample;
 *   readonly wasInterrupted: () => boolean;
 * }} session
 */
const sessionExecuteInput = (input, identity, session) => ({
  argvByCase: session.argvByCase,
  catalog: input.catalog,
  digest: input.prepared.digest,
  identity,
  interrupted: session.wasInterrupted,
  maiaCommand: session.maiaCommand,
  maiaPrefix: session.maiaPrefix,
  manifest: input.prepared.manifest,
  options: input.options,
  orcaCommand: session.orcaCommand,
  root: input.root,
  spawnSample: session.spawnSample,
});

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly options: RunnerOptions;
 *   readonly prepared: { digest: string; manifest: FixtureManifest };
 *   readonly root: string;
 * }} input
 */
const executeWithSignals = async (input) => {
  const identity = observedExecuteIdentity(input);
  const session = createExecuteSession({
    catalog: input.catalog,
    identity,
    injected: input.options.spawnSample !== undefined,
    manifest: input.prepared.manifest,
    options: input.options,
    root: input.root,
  });
  process.on("SIGINT", session.onInterrupt);
  process.on("SIGTERM", session.onInterrupt);
  try {
    return await runPreparedExecute(
      sessionExecuteInput(input, identity, session),
    );
  } finally {
    process.off("SIGINT", session.onInterrupt);
    process.off("SIGTERM", session.onInterrupt);
    await session.waitForInterruptCleanup();
  }
};

const createChildTracker = () => {
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let currentChild;
  return {
    current: () => currentChild,
    /** @param {import("node:child_process").ChildProcess} child */
    remember: (child) => {
      currentChild = child;
      const forget = () => {
        if (currentChild === child) currentChild = undefined;
      };
      child.once("exit", forget);
      child.once("error", forget);
    },
  };
};

/** @param {SpawnSample | undefined} injectedSpawn @param {(child: import("node:child_process").ChildProcess) => void} rememberChild */
const sessionSpawn = (injectedSpawn, rememberChild) =>
  injectedSpawn === undefined
    ? (/** @type {SpawnRequest} */ request) =>
        spawnMeasuredProcess(request, rememberChild)
    : (/** @type {SpawnRequest} */ request) =>
        injectedSpawn(request, rememberChild);

/** @param {{ readonly injected: boolean; readonly identity: RunIdentity }} input */
const sessionOrcaCommand = (input) =>
  input.injected
    ? "orca"
    : resolveOrcaExecutable(
        input.identity.orca.cli.status === "observed"
          ? input.identity.orca.cli.path
          : undefined,
      );

/**
 * @param {{
 *   readonly catalog: CaseCatalog;
 *   readonly identity: RunIdentity;
 *   readonly injected: boolean;
 *   readonly manifest: FixtureManifest;
 *   readonly options: RunnerOptions;
 *   readonly root: string;
 * }} input
 */
const createExecuteSession = (input) => {
  let interrupted = false;
  /** @type {Promise<void>} */
  let interruptCleanup = Promise.resolve();
  const tracker = createChildTracker();
  const onInterrupt = () => {
    interrupted = true;
    const child = tracker.current();
    if (child === undefined) return;
    terminateChild(child);
    interruptCleanup = waitForChildExit(child);
  };
  input.options.registerInterrupt?.(onInterrupt);
  const orcaCommand = sessionOrcaCommand(input);
  return {
    argvByCase: freezeExecuteArgv({
      maiaExecutable: builtArtifactPaths(input.root).cli,
      manifest: input.manifest,
      orcaExecutable: orcaCommand,
      root: input.root,
    }),
    maiaCommand: process.execPath,
    maiaPrefix: [builtArtifactPaths(input.root).cli],
    onInterrupt,
    orcaCommand,
    spawnSample: sessionSpawn(input.options.spawnSample, tracker.remember),
    waitForInterruptCleanup: () => interruptCleanup,
    wasInterrupted: () => interrupted,
  };
};

/** @param {string} outputPath @param {unknown} value */
const writePlan = (outputPath, value) => {
  assertSafeOutputPath(outputPath);
  mkdirSync(dirname(outputPath), { mode: 0o700, recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(value)}\n`, { mode: 0o600 });
};

/** @param {string | undefined} outputPath @param {unknown} value */
const writeOptionalPlan = (outputPath, value) => {
  if (outputPath !== undefined) writePlan(outputPath, value);
  return value;
};

/** @param {ParsedCli} parsed @param {RunnerOptions} options */
const selectRunnerResult = (parsed, options) => {
  const root = options.root ?? repositoryRoot;
  if (parsed.mode === "execute") {
    return runEquivalentTokenExecute({
      ...options,
      fixturePath: parsed.fixture ?? options.fixturePath,
      referenceClass: parsed.referenceClass,
      root,
    });
  }
  return createDryRunPlan({
    identity: options.identity,
    referenceClass: parsed.referenceClass,
    root,
  });
};

/** @param {unknown} value */
const executeFailed = (value) => {
  if (asRecord(value)?.mode !== "execute") return false;
  const verdict = asRecord(asRecord(value)?.verdict);
  return verdict?.overall !== "diagnostic";
};

/** @param {readonly string[]} argumentList @param {RunnerOptions} [options] */
export const runEquivalentTokenCli = async (argumentList, options) => {
  const parsed = parseEquivalentTokenArguments(argumentList);
  return writeOptionalPlan(
    parsed.out,
    await selectRunnerResult(parsed, options ?? {}),
  );
};

if (isDirectRun(import.meta.url)) {
  try {
    const result = await runEquivalentTokenCli(process.argv.slice(2));
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (executeFailed(result)) process.exitCode = 1;
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    console.error(failure);
    process.exitCode = 1;
  }
}
