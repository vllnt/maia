import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, hostname, platform, release, totalmem } from "node:os";
import { basename, relative, resolve, sep } from "node:path";
import { argv, stdout, version } from "node:process";
import { fileURLToPath, URL } from "node:url";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const candidatePath = resolve(
  repositoryRoot,
  argv[2] ??
    ".artifacts/benchmarks/integration-authorization-v1-candidate.json",
);
const archiveRoot = resolve(repositoryRoot, ".artifacts/benchmarks");
const nodeArtifactPath = resolve(
  repositoryRoot,
  "services/node/dist/bin/maia-node.mjs",
);
const cliArtifactPath = resolve(repositoryRoot, "apps/cli/dist/bin/maia.mjs");
const vitestReportPath = resolve(
  archiveRoot,
  "integration-authorization-vitest.json",
);
const maximumCandidateBytes = 256 * 1024;
const maximumVitestReportBytes = 512 * 1024;
const digestPattern = /^[0-9a-f]{64}$/u;
const revisionPattern = /^[0-9a-f]{40}$/u;
const expectedScenarios = [
  "built-cli-lifecycle",
  "cleanup-unknown-restart-fence",
  "hostile-path-replacement",
  "response-loss-replay",
];
const requiredSuiteTests = [
  {
    name: "built-cli-plan-apply-replay-restart-status-remove",
    title:
      "qualifies Codex authorization across built CLI, SDK, IPC, SQLite, restart, races, and cleanup",
  },
  {
    name: "cleanup-unknown-restart-fence",
    title: "fences restart recovery as cleanup_unknown through built status",
  },
  {
    name: "five-minute-plan-expiry",
    title: "stores a bounded five-minute Codex plan with stable command replay",
  },
  {
    name: "plan-policy-and-target-integrity",
    title:
      "applies with replay and rejects backward or stale plan-policy transitions",
  },
  {
    name: "eight-permit-admission-bound",
    title:
      "enforces owner-kind allowlist, saturation, and permit lifecycle expiry boundaries",
  },
  {
    name: "revocation-before-start-race",
    title: "denies pre-start when revocation wins dispatching race",
  },
  {
    name: "replacement-apply-vs-unsettled-spawn",
    title: "blocks authorization replacement while unsettled permits remain",
  },
  {
    name: "dispatching-restart-recovery",
    title:
      "recovers dispatching permits to cleanup_unknown and fences authorization on acquisition",
  },
  {
    name: "started-restart-recovery",
    title:
      "recovers started permits to cleanup_unknown and fences authorization on acquisition",
  },
  {
    name: "issued-restart-recovery",
    title: "recovers issued permits without enabling stale launch authority",
  },
  {
    name: "concurrent-cleanup-unknown-settlement",
    title:
      "serializes concurrent cleanup_unknown settlements under one authorization revision",
  },
];

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @param {string} message
 * @returns {never}
 */
const fail = (message) => {
  throw new Error(message);
};

/** @param {import("node:crypto").BinaryLike} bytes */
const sha256Bytes = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {string} path */
const artifactIdentity = (path) => {
  const bytes = readFileSync(path);
  return {
    bytes: bytes.byteLength,
    path: relative(repositoryRoot, path).split(sep).join("/"),
    sha256: sha256Bytes(bytes),
  };
};

/**
 * @param {unknown} candidate
 * @param {{ readonly bytes: number; readonly path: string; readonly sha256: string }} actual
 * @param {string} label
 */
const requireArtifactMatch = (candidate, actual, label) => {
  if (
    !isObject(candidate) ||
    candidate.bytes !== actual.bytes ||
    candidate.path !== actual.path ||
    candidate.sha256 !== actual.sha256 ||
    !digestPattern.test(actual.sha256)
  ) {
    fail(
      `The ${label} artifact identity does not match the qualification run.`,
    );
  }
};

/** @param {readonly string[]} arguments_ */
const git = (arguments_) =>
  execFileSync("git", arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024,
  }).trim();

const requireCleanTrackedSource = () => {
  try {
    execFileSync("git", ["diff", "--quiet", "HEAD", "--"], {
      cwd: repositoryRoot,
      stdio: "ignore",
    });
    execFileSync("git", ["diff", "--cached", "--quiet", "HEAD", "--"], {
      cwd: repositoryRoot,
      stdio: "ignore",
    });
  } catch {
    fail(
      "Integration authorization evidence requires a clean tracked source tree.",
    );
  }
  const untracked = git(["status", "--porcelain=v1", "--untracked-files=all"])
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("?? .pi/"));
  if (untracked.length > 0) {
    fail(
      "Integration authorization evidence rejects untracked source or build inputs.",
    );
  }
};

if (platform() !== "darwin" || arch() !== "arm64") {
  fail("Integration authorization evidence requires a real darwin-arm64 host.");
}
if (version !== "v24.19.0") {
  fail("Integration authorization evidence requires Node 24.19.0.");
}
requireCleanTrackedSource();

const candidateStats = statSync(candidatePath);
if (
  !candidateStats.isFile() ||
  candidateStats.size <= 0 ||
  candidateStats.size > maximumCandidateBytes
) {
  fail("The integration authorization evidence candidate has an invalid size.");
}
const candidateBytes = readFileSync(candidatePath);
/** @type {unknown} */
const candidate = JSON.parse(candidateBytes.toString("utf8"));
if (
  !isObject(candidate) ||
  candidate.schemaVersion !==
    "maia.integration-authorization-qualification/v1" ||
  candidate.releaseQualified !== false ||
  !isObject(candidate.artifacts) ||
  !Array.isArray(candidate.scenarios)
) {
  fail("The integration authorization evidence candidate is invalid.");
}
const sourceRevision = git(["rev-parse", "HEAD"]);
if (
  !revisionPattern.test(sourceRevision) ||
  candidate.sourceRevision !== sourceRevision
) {
  fail("The integration authorization evidence source revision is stale.");
}
/** @type {unknown[]} */
const scenarios = candidate.scenarios;
const scenarioNames = scenarios
  .map((scenario) => (isObject(scenario) ? scenario.name : undefined))
  .sort();
if (
  scenarioNames.length !== expectedScenarios.length ||
  !expectedScenarios.every((name, index) => scenarioNames[index] === name) ||
  !scenarios.every(
    (scenario) => isObject(scenario) && scenario.result === "passed",
  )
) {
  fail("The built integration authorization scenario matrix is incomplete.");
}

const vitestReportStats = statSync(vitestReportPath);
if (
  !vitestReportStats.isFile() ||
  vitestReportStats.size <= 0 ||
  vitestReportStats.size > maximumVitestReportBytes
) {
  fail("The integration authorization test report has an invalid size.");
}
const vitestReportBytes = readFileSync(vitestReportPath);
/** @type {unknown} */
const vitestReport = JSON.parse(vitestReportBytes.toString("utf8"));
if (
  !isObject(vitestReport) ||
  vitestReport.success !== true ||
  vitestReport.numFailedTests !== 0 ||
  typeof vitestReport.numPassedTests !== "number" ||
  vitestReport.numPassedTests < requiredSuiteTests.length ||
  !Array.isArray(vitestReport.testResults)
) {
  fail("The integration authorization test report is not green.");
}
const passedTitles = new Set(
  vitestReport.testResults.flatMap((testResult) => {
    if (!isObject(testResult) || !Array.isArray(testResult.assertionResults))
      return [];
    return testResult.assertionResults.flatMap((assertion) =>
      isObject(assertion) &&
      assertion.status === "passed" &&
      typeof assertion.title === "string"
        ? [assertion.title]
        : [],
    );
  }),
);
if (!requiredSuiteTests.every((test) => passedTitles.has(test.title))) {
  fail("The integration authorization test report is missing a required gate.");
}
const qualificationMatrix = [
  ...new Set([
    ...expectedScenarios,
    ...requiredSuiteTests.map((test) => test.name),
  ]),
].sort();

const nodeArtifact = artifactIdentity(nodeArtifactPath);
const cliArtifact = artifactIdentity(cliArtifactPath);
requireArtifactMatch(candidate.artifacts.node, nodeArtifact, "node");
requireArtifactMatch(candidate.artifacts.cli, cliArtifact, "CLI");

const runId = randomUUID();
const archiveDirectory = resolve(
  archiveRoot,
  `integration-authorization-${sourceRevision.slice(0, 7)}-${runId}`,
);
mkdirSync(archiveDirectory, { mode: 0o700, recursive: false });

/** @param {string} sourcePath */
const copyPrivate = (sourcePath) => {
  const destinationPath = resolve(archiveDirectory, basename(sourcePath));
  copyFileSync(sourcePath, destinationPath);
  chmodSync(destinationPath, 0o600);
  return destinationPath;
};

const archivedNodePath = copyPrivate(nodeArtifactPath);
const archivedCliPath = copyPrivate(cliArtifactPath);
const archivedVitestReportPath = copyPrivate(vitestReportPath);
const observationsPath = resolve(
  archiveDirectory,
  "qualification-observations.json",
);
writeFileSync(observationsPath, candidateBytes, { flag: "wx", mode: 0o600 });

const evidence = {
  artifacts: {
    cli: {
      ...cliArtifact,
      archivedAs: basename(archivedCliPath),
    },
    node: {
      ...nodeArtifact,
      archivedAs: basename(archivedNodePath),
    },
  },
  consumersEnabled: false,
  host: {
    architecture: arch(),
    cpuModel: cpus()[0]?.model ?? "unavailable",
    hostname: hostname(),
    logicalCpuCount: cpus().length,
    memoryBytes: totalmem(),
    node: version,
    osRelease: release(),
    platform: platform(),
  },
  matrix: qualificationMatrix,
  modelCapableExecutableUsed: false,
  modelTurns: 0,
  observations: {
    bytes: candidateBytes.byteLength,
    path: basename(observationsPath),
    sha256: sha256Bytes(candidateBytes),
  },
  phase: "source_qualified",
  recordedAt: new Date().toISOString(),
  releaseQualified: false,
  runId,
  schemaVersion: "maia.integration-authorization-evidence/v1",
  sourceRevision,
  testReport: {
    assertionsPassed: vitestReport.numPassedTests,
    bytes: vitestReportBytes.byteLength,
    path: basename(archivedVitestReportPath),
    sha256: sha256Bytes(vitestReportBytes),
  },
  verificationCommand:
    "pnpm --filter @maiaos/node test:integration-authorization",
};
const evidencePath = resolve(
  archiveDirectory,
  "integration-authorization-evidence.json",
);
const evidenceBytes = Buffer.from(
  `${JSON.stringify(evidence, undefined, 2)}\n`,
);
writeFileSync(evidencePath, evidenceBytes, { flag: "wx", mode: 0o600 });

const archivedFiles = [
  archivedCliPath,
  archivedVitestReportPath,
  evidencePath,
  archivedNodePath,
  observationsPath,
]
  .map((path) => ({
    bytes: statSync(path).size,
    name: basename(path),
    sha256: sha256Bytes(readFileSync(path)),
  }))
  .sort((left, right) => left.name.localeCompare(right.name));
const archiveManifest = {
  files: archivedFiles,
  releaseQualified: false,
  runId,
  schemaVersion: "maia.integration-authorization-archive/v1",
  sourceRevision,
};
const archiveManifestPath = resolve(archiveDirectory, "archive-manifest.json");
writeFileSync(
  archiveManifestPath,
  `${JSON.stringify(archiveManifest, undefined, 2)}\n`,
  { flag: "wx", mode: 0o600 },
);

stdout.write(
  `${JSON.stringify({
    archivePath: relative(repositoryRoot, archiveDirectory)
      .split(sep)
      .join("/"),
    evidenceSha256: sha256Bytes(evidenceBytes),
    phase: evidence.phase,
    releaseQualified: false,
    runId,
    sourceRevision,
  })}\n`,
);
