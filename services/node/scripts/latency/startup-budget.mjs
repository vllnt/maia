import { createHash } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { cpus, release, totalmem } from "node:os";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  nativeNoticeHeading,
  verifyReleaseManifest,
} from "../../../../scripts/lib/release/native-release-artifacts.mjs";
import { NODE_BUNDLE_FILES } from "../../dist/bundle/index.js";
import { requirePinnedNodeVersion } from "../bundle/runtime-version.mjs";
import { runBoundedProcess } from "../process-host/process-tree.mjs";

import { archiveStartupEvidence } from "./startup-evidence-archive.mjs";
import {
  localUnqualifiedReferenceClass,
  observeStartupLoadAverage,
  startupEvidenceRerunPolicy,
  startupEvidenceSchemaVersion,
  validateStartupReference,
} from "./startup-reference.mjs";

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const repositoryDirectory = resolve(packageDirectory, "../..");
const nodeVersionFile = resolve(repositoryDirectory, ".node-version");
const cliPackageDirectory = resolve(packageDirectory, "../../apps/cli");
const cliBinary = resolve(cliPackageDirectory, "dist/bin/maia.mjs");
const cliSourceMap = resolve(cliPackageDirectory, "dist/bin/maia.mjs.map");
const cliMetafile = resolve(cliPackageDirectory, "dist/bin/maia.meta.json");
const cliNotices = resolve(cliPackageDirectory, "dist/bin/maia.NOTICES.txt");
const cliSbom = resolve(cliPackageDirectory, "dist/bin/maia.cdx.json");
/** The bundle holds the code, so the size budget and the source map are its. */
const nodeBinary = resolve(
  packageDirectory,
  "dist/bin",
  NODE_BUNDLE_FILES.main,
);
const nodeSourceMap = `${nodeBinary}.map`;
const nodeMetafile = resolve(packageDirectory, "dist/bin/maia-node.meta.json");
const nodeNotices = resolve(packageDirectory, "dist/bin/maia-node.NOTICES.txt");
const nodeReleaseManifest = resolve(
  packageDirectory,
  "dist/bin/maia-node.release.json",
);
const nodeSbom = resolve(packageDirectory, "dist/bin/maia-node.cdx.json");
const startupEvidence = resolve(
  packageDirectory,
  "../../.artifacts/benchmarks/node-startup.json",
);
const startupEvidenceHistory = resolve(
  packageDirectory,
  "../../.artifacts/benchmarks/node-startup-history",
);
// The Node bundle measured 3,037,358 bytes on 2 October 2026 (Effect 4.0.0,
// D-065); about 10% headroom. src/bin/testing/benchmark-evidence.ts records
// the same ceiling in the evidence.
const maximumNodeBundleBytes = 3392 * 1024;
// The CLI standalone ceiling of apps/cli/src/bin/maia.test.ts (D-065, S18, S11, S12b, S14, S44).
const maximumCliBundleBytes = 328 * 1024;
const maximumStartupEvidenceBytes = 256 * 1024;
const maximumStartupBudgetMilliseconds = 90_000;
const maximumSupportingArtifactBytes = 8 * 1024 * 1024;
const maximumExecutableInspectionBytes = 16 * 1024 * 1024;
const vitestBinary = resolve(
  packageDirectory,
  "node_modules/vitest/vitest.mjs",
);
const sourceRevision = process.env.GITHUB_SHA ?? "working-tree";
const startupPhases = [
  "profile_paths",
  "profile_lock",
  "database_runtime",
  "observability",
  "database",
  "local_credential",
  "local_server",
  "readiness_publish",
];
const sampleSummarySchema = Schema.Struct({
  maxMs: Schema.Number,
  p50Ms: Schema.Number,
  p95Ms: Schema.Number,
  samplesMs: Schema.Array(Schema.Number),
});
const startupEvidenceSchema = Schema.Struct({
  artifacts: Schema.Struct({
    cli: Schema.Struct({ bytes: Schema.Number, sha256: Schema.String }),
    node: Schema.Struct({ bytes: Schema.Number, sha256: Schema.String }),
  }),
  budgetsBytes: Schema.Struct({
    cliBundleMax: Schema.Number,
    cliStatusOutputMax: Schema.Number,
    nodeBundleMax: Schema.Number,
  }),
  budgetsMs: Schema.Struct({
    authenticatedReadinessP95: Schema.Number,
    bootstrapP95: Schema.Number,
    cliStatusP95: Schema.Number,
    sdkStatusP95: Schema.Number,
  }),
  capturedAt: Schema.String,
  host: Schema.Struct({
    architecture: Schema.String,
    cpuCount: Schema.Number,
    cpuModel: Schema.String,
    freeMemoryBytes: Schema.Number,
    loadAverage: Schema.Union([
      Schema.Struct({
        fifteen: Schema.Number,
        five: Schema.Number,
        one: Schema.Number,
        status: Schema.Literal("observed"),
      }),
      Schema.Struct({
        reason: Schema.Literal("platform_unsupported"),
        status: Schema.Literal("unavailable"),
      }),
    ]),
    memoryBytes: Schema.Number,
    node: Schema.String,
    osRelease: Schema.String,
    platform: Schema.String,
  }),
  measurements: Schema.Struct({
    authenticatedReadiness: sampleSummarySchema,
    bootstrap: sampleSummarySchema,
    cliStatus: sampleSummarySchema,
    cliStatusOutputBytes: Schema.Array(Schema.Number),
    sdkStatus: sampleSummarySchema,
    startupPhases: Schema.Array(
      Schema.Struct({
        phase: Schema.Literals(startupPhases),
        summary: sampleSummarySchema,
      }),
    ),
  }),
  policy: Schema.Struct({
    hardGateFailureRemainsFailure: Schema.Literal(true),
    referenceRequiresObservedHostLoad: Schema.Literal(true),
    retryDoesNotReclassifyPriorFailure: Schema.Literal(true),
  }),
  reference: Schema.Struct({
    artifactName: Schema.String,
    class: Schema.String,
    runAttempt: Schema.Number,
    runnerImage: Schema.String,
    runnerImageVersion: Schema.String,
    runUrl: Schema.String,
  }),
  revision: Schema.String,
  schemaVersion: Schema.Literal(startupEvidenceSchemaVersion),
  verdict: Schema.Struct({
    authenticatedReadiness: Schema.Literals(["fail", "pass"]),
    bootstrap: Schema.Literals(["fail", "pass"]),
    cliStatus: Schema.Literals(["fail", "pass"]),
    overall: Schema.Literals(["fail", "pass"]),
    sdkStatus: Schema.Literals(["fail", "pass"]),
  }),
});
const decodeStartupEvidence = Schema.decodeUnknownSync(startupEvidenceSchema, {
  errors: "all",
  onExcessProperty: "error",
  reportInput: false,
});

/** @param {string} name @param {string} fallback @param {number} maximumLength */
const readBoundedEnvironment = (name, fallback, maximumLength) => {
  const value = process.env[name] ?? fallback;
  if (value.length === 0 || value.length > maximumLength) {
    throw new Error("The startup benchmark reference identity is invalid.");
  }
  return value;
};

/**
 * @typedef {{
 *   readonly maxMs: number,
 *   readonly p50Ms: number,
 *   readonly p95Ms: number,
 *   readonly samplesMs: ReadonlyArray<number>
 * }} SampleSummary
 */

/**
 * @typedef {{
 *   readonly authenticatedReadiness: SampleSummary,
 *   readonly bootstrap: SampleSummary,
 *   readonly cliStatus: SampleSummary,
 *   readonly cliStatusOutputBytes: ReadonlyArray<number>,
 *   readonly sdkStatus: SampleSummary,
 *   readonly startupPhases: ReadonlyArray<{
 *     readonly phase: string,
 *     readonly summary: SampleSummary
 *   }>
 * }} StartupMeasurements
 */

/** @param {SampleSummary} summary */
const validateSampleSummary = (summary) => {
  if (
    summary.samplesMs.length !== 30 ||
    summary.samplesMs.some((sample) => sample < 0)
  ) {
    throw new Error("A startup benchmark distribution is invalid.");
  }
  const ordered = summary.samplesMs.toSorted((left, right) => left - right);
  if (
    summary.p50Ms !== ordered[14] ||
    summary.p95Ms !== ordered[28] ||
    summary.maxMs !== ordered[29]
  ) {
    throw new Error("A startup benchmark summary is inconsistent.");
  }
};

/** @param {StartupMeasurements} measurements */
const validateStartupMeasurements = (measurements) => {
  validateSampleSummary(measurements.bootstrap);
  validateSampleSummary(measurements.authenticatedReadiness);
  validateSampleSummary(measurements.cliStatus);
  validateSampleSummary(measurements.sdkStatus);
  if (
    measurements.cliStatusOutputBytes.length !== 30 ||
    measurements.cliStatusOutputBytes.some(
      (bytes) => !Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 2048,
    )
  ) {
    throw new Error("The CLI status output byte distribution is invalid.");
  }
  if (
    measurements.startupPhases.length !== startupPhases.length ||
    measurements.startupPhases.some(
      ({ phase }, index) => phase !== startupPhases[index],
    )
  ) {
    throw new Error("The startup benchmark phase set is invalid.");
  }
  measurements.startupPhases.forEach(({ summary }) => {
    validateSampleSummary(summary);
  });
};

/**
 * @typedef {Readonly<{
 *   binary: string,
 *   displayName: string,
 *   maximumBytes: number,
 *   metafile: string,
 *   notices: string,
 *   sourceMap: string,
 *   sbom: string,
 * }>} StandaloneArtifact
 * @typedef {Readonly<{ bytes: number; sha256: string }>} ArtifactIdentity
 */

/** @param {string} content @param {string} displayName */
const validateMetafile = (content, displayName) => {
  const value = /** @type {unknown} */ (JSON.parse(content));
  if (
    !Predicate.isObject(value) ||
    !Predicate.isObject(value.inputs) ||
    Object.keys(value.inputs).length === 0
  ) {
    throw new Error(`${displayName} esbuild metafile is invalid.`);
  }
};

/** @param {string} content @param {string} displayName */
const validateSourceMap = (content, displayName) => {
  const value = /** @type {unknown} */ (JSON.parse(content));
  if (
    !Predicate.isObject(value) ||
    value.version !== 3 ||
    !Array.isArray(value.sources) ||
    value.sources.length === 0 ||
    value.sources.some(
      (source) => typeof source !== "string" || source === "",
    ) ||
    "sourcesContent" in value
  ) {
    throw new Error(`${displayName} external source map is invalid.`);
  }
};

/** @param {unknown} value @param {string} displayName */
const readSbomComponents = (value, displayName) => {
  if (
    !Predicate.isObject(value) ||
    value.bomFormat !== "CycloneDX" ||
    value.specVersion !== "1.6" ||
    !Predicate.isObject(value.metadata) ||
    !Predicate.isObject(value.metadata.component) ||
    !Array.isArray(value.metadata.component.hashes) ||
    !Array.isArray(value.components)
  ) {
    throw new Error(`${displayName} CycloneDX 1.6 SBOM is invalid.`);
  }
  return {
    components: /** @type {ReadonlyArray<unknown>} */ (value.components),
    hashes: /** @type {ReadonlyArray<unknown>} */ (
      value.metadata.component.hashes
    ),
  };
};

/** @param {unknown} component @param {string} displayName */
const noticeHeading = (component, displayName) => {
  if (
    !Predicate.isObject(component) ||
    typeof component.name !== "string" ||
    component.name === "" ||
    typeof component.version !== "string" ||
    component.version === "" ||
    !Array.isArray(component.properties)
  ) {
    throw new Error(`${displayName} SBOM contains an invalid component.`);
  }
  const thirdParty = component.properties.some(
    (property) =>
      Predicate.isObject(property) &&
      property.name === "maia:source-kind" &&
      property.value === "third-party",
  );
  return thirdParty ? `${component.name} ${component.version}` : undefined;
};

/** @param {string} content @param {ReadonlyArray<unknown>} components @param {string} displayName */
const validateNotices = (content, components, displayName) => {
  if (!content.startsWith(`${displayName} third-party notices\n`)) {
    throw new Error(`${displayName} third-party notices are invalid.`);
  }
  const expected = components
    .map((component) => noticeHeading(component, displayName))
    .filter((heading) => heading !== undefined)
    .toSorted((left, right) => left.localeCompare(right));
  const thirdPartyContent =
    content.split(`\n${nativeNoticeHeading}\n`, 1)[0] ?? content;
  const sections = thirdPartyContent.split(`${"=".repeat(80)}\n`).slice(1);
  const actual = sections.map((section) => section.split("\n", 1)[0] ?? "");
  if (
    expected.length === 0 ||
    JSON.stringify(actual) !== JSON.stringify(expected) ||
    sections.some(
      (section) =>
        !section.includes("\nDeclared license: ") ||
        !/\n--- [^\n]+ ---\n/u.test(section),
    )
  ) {
    throw new Error(`${displayName} third-party notices are incomplete.`);
  }
};

/** @param {ReadonlyArray<string>} paths */
const validateSupportingArtifacts = async (paths) => {
  const values = await Promise.all(
    paths.map(async (path) => ({ path, value: await stat(path) })),
  );
  const invalid = values.find(
    ({ value }) =>
      value.size === 0 || value.size > maximumSupportingArtifactBytes,
  );
  if (invalid !== undefined) {
    throw new Error(`${invalid.path} has an invalid size.`);
  }
};

/** @param {StandaloneArtifact} artifact @param {string} sha256 */
const verifySupportingEvidence = async (artifact, sha256) => {
  const support = [
    artifact.sourceMap,
    artifact.metafile,
    artifact.notices,
    artifact.sbom,
  ];
  await validateSupportingArtifacts(support);
  const [metafile, notices, sbom, sourceMap] = await Promise.all([
    readFile(artifact.metafile, "utf8"),
    readFile(artifact.notices, "utf8"),
    readFile(artifact.sbom, "utf8"),
    readFile(artifact.sourceMap, "utf8"),
  ]);
  validateMetafile(metafile, artifact.displayName);
  validateSourceMap(sourceMap, artifact.displayName);
  const parsed = readSbomComponents(JSON.parse(sbom), artifact.displayName);
  const identifies = parsed.hashes.some(
    (hash) =>
      Predicate.isObject(hash) &&
      hash.alg === "SHA-256" &&
      hash.content === sha256,
  );
  if (!identifies) {
    throw new Error(`${artifact.displayName} SBOM has the wrong digest.`);
  }
  validateNotices(notices, parsed.components, artifact.displayName);
};

/** @param {StandaloneArtifact} artifact @returns {Promise<ArtifactIdentity>} */
const verifyStandaloneArtifact = async (artifact) => {
  const binary = await stat(artifact.binary);
  if (binary.size === 0 || binary.size > maximumExecutableInspectionBytes) {
    throw new Error(
      `${artifact.displayName} has an invalid inspectable size of ${String(binary.size)} bytes.`,
    );
  }
  const bytes = await readFile(artifact.binary);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await verifySupportingEvidence(artifact, sha256);
  process.stdout.write(
    `${artifact.displayName} bundle bytes: ${String(binary.size)}\n`,
  );
  return { bytes: binary.size, sha256 };
};

await mkdir(dirname(startupEvidence), { mode: 0o700, recursive: true });
await archiveStartupEvidence({
  historyDirectory: startupEvidenceHistory,
  livePath: startupEvidence,
});
const performanceArtifactName = readBoundedEnvironment(
  "MAIA_NODE_PERFORMANCE_ARTIFACT_NAME",
  "node-startup-local",
  128,
);
const performanceReferenceClass = readBoundedEnvironment(
  "MAIA_NODE_PERFORMANCE_REFERENCE_CLASS",
  localUnqualifiedReferenceClass,
  64,
);
const performanceRunAttempt = readBoundedEnvironment(
  "GITHUB_RUN_ATTEMPT",
  "0",
  16,
);
const performanceRunnerImage = readBoundedEnvironment("ImageOS", "local", 64);
const performanceRunnerImageVersion = readBoundedEnvironment(
  "ImageVersion",
  "unavailable",
  64,
);
const performanceRunUrl = readBoundedEnvironment(
  "MAIA_NODE_PERFORMANCE_RUN_URL",
  "local",
  2048,
);
const processors = cpus();
const processor = processors[0];
if (processor === undefined || processor.model.trim() === "") {
  throw new Error("The startup benchmark host identity is invalid.");
}
const loadAverage = observeStartupLoadAverage();
const reference = validateStartupReference({
  architecture: process.arch,
  artifactName: performanceArtifactName,
  cpuCount: processors.length,
  cpuModel: processor.model,
  githubActions: process.env.GITHUB_ACTIONS ?? "",
  githubRepository: process.env.GITHUB_REPOSITORY ?? "",
  githubRunId: process.env.GITHUB_RUN_ID ?? "",
  githubServerUrl: process.env.GITHUB_SERVER_URL ?? "",
  githubSha: process.env.GITHUB_SHA ?? "",
  loadAverageStatus: loadAverage.status,
  memoryBytes: totalmem(),
  platform: process.platform,
  referenceClass: performanceReferenceClass,
  runAttempt: performanceRunAttempt,
  runnerArchitecture: process.env.RUNNER_ARCH ?? "",
  runnerEnvironment: process.env.RUNNER_ENVIRONMENT ?? "",
  runnerImage: performanceRunnerImage,
  runnerImageVersion: performanceRunnerImageVersion,
  runnerOperatingSystem: process.env.RUNNER_OS ?? "",
  runUrl: performanceRunUrl,
  sourceRevision,
});
await requirePinnedNodeVersion({
  actualVersion: process.version,
  versionFile: nodeVersionFile,
});
const cliArtifact = await verifyStandaloneArtifact({
  binary: cliBinary,
  displayName: "Maia CLI",
  maximumBytes: maximumCliBundleBytes,
  metafile: cliMetafile,
  notices: cliNotices,
  sbom: cliSbom,
  sourceMap: cliSourceMap,
});
const nodeArtifact = await verifyStandaloneArtifact({
  binary: nodeBinary,
  displayName: "Maia Node",
  maximumBytes: maximumNodeBundleBytes,
  metafile: nodeMetafile,
  notices: nodeNotices,
  sbom: nodeSbom,
  sourceMap: nodeSourceMap,
});
const nodeRelease = verifyReleaseManifest(
  nodeReleaseManifest,
  repositoryDirectory,
);
const expectedNativeArtifactCount =
  process.platform === "darwin" && process.arch === "arm64" ? 1 : 0;
if (
  nodeRelease.nativeArtifactCount !== expectedNativeArtifactCount ||
  nodeRelease.releaseQualified ||
  nodeRelease.missingReleaseEvidence.length === 0
) {
  throw new Error(
    "The Maia Node release evidence is incomplete or overstated.",
  );
}
process.stdout.write(
  `Maia Node bound release artifacts: ${String(nodeRelease.artifactCount)} files, ${String(nodeRelease.boundArtifactBytes)} bytes (no accepted combined ceiling)\n`,
);
const result = await Effect.runPromise(
  runBoundedProcess({
    arguments: [
      vitestBinary,
      "run",
      "src/bin/maia-node.integration.test.ts",
      "--testNamePattern",
      "keeps 30 real startup",
    ],
    command: process.execPath,
    cwd: packageDirectory,
    deadlineMilliseconds: maximumStartupBudgetMilliseconds,
    environment: {
      ...process.env,
      ["MAIA_CLI_BUNDLE_BYTES"]: String(cliArtifact.bytes),
      ["MAIA_CLI_BUNDLE_SHA256"]: cliArtifact.sha256,
      ["MAIA_NODE_BUNDLE_BYTES"]: String(nodeArtifact.bytes),
      ["MAIA_NODE_BUNDLE_SHA256"]: nodeArtifact.sha256,
      ["MAIA_NODE_PERFORMANCE_ARTIFACT_NAME"]: performanceArtifactName,
      ["MAIA_NODE_PERFORMANCE_REFERENCE_CLASS"]: performanceReferenceClass,
      ["MAIA_NODE_PERFORMANCE_RUN_ATTEMPT"]: performanceRunAttempt,
      ["MAIA_NODE_PERFORMANCE_RUN_URL"]: performanceRunUrl,
      ["MAIA_NODE_PERFORMANCE_RUNNER_IMAGE"]: performanceRunnerImage,
      ["MAIA_NODE_PERFORMANCE_RUNNER_IMAGE_VERSION"]:
        performanceRunnerImageVersion,
      ["MAIA_NODE_PERFORMANCE_TEST"]: "1",
      ["MAIA_NODE_SOURCE_REVISION"]: sourceRevision,
      ["MAIA_NODE_STARTUP_ARTIFACT_PATH"]: startupEvidence,
    },
    stdio: "inherit",
  }),
);
if (result.timedOut) throw new Error("The startup budget process timed out.");
if (result.signal !== null) {
  throw new Error(`The startup budget process ended with ${result.signal}.`);
}

const evidenceMetadata = await stat(startupEvidence);
if (
  evidenceMetadata.size === 0 ||
  evidenceMetadata.size > maximumStartupEvidenceBytes
) {
  throw new Error("The startup benchmark evidence has an invalid size.");
}
const evidence = decodeStartupEvidence(
  /** @type {unknown} */ (JSON.parse(await readFile(startupEvidence, "utf8"))),
);
if (
  evidence.artifacts.cli.bytes !== cliArtifact.bytes ||
  evidence.artifacts.cli.sha256 !== cliArtifact.sha256 ||
  evidence.artifacts.node.bytes !== nodeArtifact.bytes ||
  evidence.artifacts.node.sha256 !== nodeArtifact.sha256 ||
  evidence.budgetsBytes.cliBundleMax !== maximumCliBundleBytes ||
  evidence.budgetsBytes.cliStatusOutputMax !== 2048 ||
  evidence.budgetsBytes.nodeBundleMax !== maximumNodeBundleBytes ||
  evidence.budgetsMs.authenticatedReadinessP95 !== 200 ||
  evidence.budgetsMs.bootstrapP95 !== 250 ||
  evidence.budgetsMs.cliStatusP95 !== 150 ||
  evidence.budgetsMs.sdkStatusP95 !== 150 ||
  processor === undefined ||
  processor.model.trim() === "" ||
  evidence.host.architecture !== process.arch ||
  evidence.host.cpuCount !== processors.length ||
  evidence.host.cpuModel !== processor.model ||
  !Number.isSafeInteger(evidence.host.freeMemoryBytes) ||
  evidence.host.freeMemoryBytes < 0 ||
  evidence.host.freeMemoryBytes > evidence.host.memoryBytes ||
  evidence.host.loadAverage.status !== loadAverage.status ||
  evidence.host.memoryBytes !== totalmem() ||
  evidence.host.node !== process.version ||
  evidence.host.osRelease !== release() ||
  evidence.host.platform !== process.platform ||
  evidence.policy.hardGateFailureRemainsFailure !==
    startupEvidenceRerunPolicy.hardGateFailureRemainsFailure ||
  evidence.policy.referenceRequiresObservedHostLoad !==
    startupEvidenceRerunPolicy.referenceRequiresObservedHostLoad ||
  evidence.policy.retryDoesNotReclassifyPriorFailure !==
    startupEvidenceRerunPolicy.retryDoesNotReclassifyPriorFailure ||
  evidence.schemaVersion !== startupEvidenceSchemaVersion ||
  evidence.verdict.authenticatedReadiness !==
    (evidence.measurements.authenticatedReadiness.p95Ms <= 200
      ? "pass"
      : "fail") ||
  evidence.verdict.bootstrap !==
    (evidence.measurements.bootstrap.p95Ms <= 250 ? "pass" : "fail") ||
  evidence.verdict.cliStatus !==
    (evidence.measurements.cliStatus.p95Ms <= 150 ? "pass" : "fail") ||
  evidence.verdict.sdkStatus !==
    (evidence.measurements.sdkStatus.p95Ms <= 150 ? "pass" : "fail") ||
  evidence.verdict.overall !==
    (evidence.verdict.authenticatedReadiness === "pass" &&
    evidence.verdict.bootstrap === "pass" &&
    evidence.verdict.cliStatus === "pass" &&
    evidence.verdict.sdkStatus === "pass"
      ? "pass"
      : "fail") ||
  evidence.reference.artifactName !== performanceArtifactName ||
  evidence.reference.class !== performanceReferenceClass ||
  evidence.reference.runAttempt !== reference.runAttempt ||
  evidence.reference.runnerImage !== performanceRunnerImage ||
  evidence.reference.runnerImageVersion !== performanceRunnerImageVersion ||
  evidence.reference.runUrl !== performanceRunUrl ||
  evidence.revision !== sourceRevision
) {
  throw new Error("The startup benchmark evidence is invalid or stale.");
}
validateStartupMeasurements(evidence.measurements);
process.stdout.write(
  `startup evidence verdict: ${JSON.stringify(evidence.verdict)}\n` +
    `startup evidence host load: ${JSON.stringify(evidence.host.loadAverage)}\n` +
    `startup evidence policy: ${JSON.stringify(evidence.policy)}\n`,
);
/** @param {string} displayName @param {number} maximumBytes @param {ArtifactIdentity} artifact */
const enforceExecutableSize = (displayName, maximumBytes, artifact) => {
  if (artifact.bytes > maximumBytes) {
    throw new Error(
      `${displayName} is ${String(artifact.bytes)} bytes; the limit is ${String(maximumBytes)} bytes.`,
    );
  }
};
enforceExecutableSize("Maia CLI", maximumCliBundleBytes, cliArtifact);
enforceExecutableSize("Maia Node", maximumNodeBundleBytes, nodeArtifact);
process.exitCode = result.code ?? 1;
