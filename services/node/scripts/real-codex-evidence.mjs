import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { arch, cpus, hostname, platform, release, totalmem } from "node:os";
import { basename, resolve } from "node:path";
import { env, stdout, version } from "node:process";
import { fileURLToPath, URL } from "node:url";

import { requireTrustedEvidencePath } from "./evidence-path-policy.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageRoot, "../..");
const archiveRoot = resolve(repositoryRoot, ".artifacts/benchmarks");
const codingEvidence = env.MAIA_REAL_CODEX_CODING_EVIDENCE === "1";
const candidatePath = resolve(archiveRoot, "real-codex-v2-candidate.json");
const stagedArtifactRoot = resolve(archiveRoot, "real-codex-v2-artifacts");
const reportPath = resolve(
  archiveRoot,
  codingEvidence ? "real-codex-coding-vitest.json" : "real-codex-vitest.json",
);
const releaseManifestPath = resolve(
  packageRoot,
  "dist/bin/maia-node.release.json",
);
const maximumArtifactBytes = 8 * 1024 * 1024;
const maximumEvidenceBytes = 256 * 1024;
const maximumReportBytes = 1024 * 1024;
const gitEnvironment = Object.freeze({
  ["GIT_CONFIG_GLOBAL"]: "/dev/null",
  ["GIT_CONFIG_NOSYSTEM"]: "1",
  ["LANG"]: "C",
  ["PATH"]: "/usr/bin:/bin:/usr/sbin:/sbin",
});
const missingReleaseEvidence = [
  "macos-hardened-runtime-helper-signature",
  "npm-clean-install-boundary",
  "npm-node-package-closure",
  "npm-node-tarball-integrity",
  "npm-registry-provenance",
];
const officialCodexAuthority =
  "Developer ID Application: OpenAI OpCo, LLC (2DC432GLL2)";
const officialCodexIdentifier = "codex";
const officialCodexTeamIdentifier = "2DC432GLL2";
const lifecycleEvents = [
  "session.created",
  "session.start.requested",
  "session.runtime.started",
  "turn.queued",
  "turn.dispatching",
  "turn.started",
  "turn.completed",
  "session.runtime.recovery.requested",
  "session.runtime.resumed",
];
const codingEvents = [
  "session.created",
  "session.start.requested",
  "session.runtime.started",
  "session.runtime.recovery.requested",
  "session.runtime.resumed",
  "turn.queued",
  "turn.dispatching",
  "turn.started",
  "turn.completed",
  "session.runtime.recovery.requested",
  "session.runtime.resumed",
];
const codingTestName =
  "built bounded real Codex coding task [identity-validated turn-source-candidate test entries] completes one workspace-write task with response-loss and restart recovery";
const turnTestName =
  "built real Codex session turn [identity-validated turn-source-candidate test entries] binds a digest-pinned runtime to a durable CLI turn and cleans its tree";
const crashTestName =
  "built real Codex session [requires linux-delegated-cgroup-v2] resumes the exact durable official thread after active node crash cleanup";

/** @param {string} message @returns {never} */
const fail = (message) => {
  throw new Error(message);
};

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {import("node:crypto").BinaryLike} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {readonly string[]} arguments_ */
const git = (arguments_) =>
  execFileSync("/usr/bin/git", arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    env: gitEnvironment,
    maxBuffer: 1024 * 1024,
  }).trim();

const requireCleanSource = () => {
  try {
    execFileSync("/usr/bin/git", ["diff", "--quiet", "HEAD", "--"], {
      cwd: repositoryRoot,
      env: gitEnvironment,
      stdio: "ignore",
    });
    execFileSync(
      "/usr/bin/git",
      ["diff", "--cached", "--quiet", "HEAD", "--"],
      {
        cwd: repositoryRoot,
        env: gitEnvironment,
        stdio: "ignore",
      },
    );
  } catch {
    fail("Real Codex evidence requires a clean tracked source tree.");
  }
  const untracked = git(["status", "--porcelain=v1", "--untracked-files=all"])
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("?? .pi/"));
  if (untracked.length > 0) {
    fail("Real Codex evidence rejects untracked source inputs.");
  }
};

/** @param {import("node:fs").BigIntStats} left @param {import("node:fs").BigIntStats} right */
const sameFileIdentity = (left, right) =>
  left.dev === right.dev &&
  left.ino === right.ino &&
  left.size === right.size &&
  left.ctimeNs === right.ctimeNs &&
  left.mtimeNs === right.mtimeNs;

/** @param {string} path @param {number} maximumBytes @param {string} label */
const readStableRegularFile = (path, maximumBytes, label) => {
  requireTrustedEvidencePath(path, repositoryRoot, label);
  const before = lstatSync(path, { bigint: true });
  if (
    !before.isFile() ||
    before.isSymbolicLink() ||
    before.size <= 0n ||
    before.size > BigInt(maximumBytes)
  ) {
    fail(`${label} is not a bounded regular file.`);
  }
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(descriptor, { bigint: true });
    const bytes = readFileSync(descriptor);
    const after = fstatSync(descriptor, { bigint: true });
    const pathAfter = lstatSync(path, { bigint: true });
    if (
      !sameFileIdentity(before, opened) ||
      !sameFileIdentity(opened, after) ||
      !sameFileIdentity(after, pathAfter) ||
      bytes.byteLength !== Number(after.size)
    ) {
      fail(`${label} changed while it was read.`);
    }
    return bytes;
  } finally {
    closeSync(descriptor);
  }
};

/** @param {string} path @param {number} maximumBytes @param {string} label */
const readJson = (path, maximumBytes, label) => {
  const bytes = readStableRegularFile(path, maximumBytes, label);
  return { bytes, value: JSON.parse(bytes.toString("utf8")) };
};

/** @param {unknown} value @param {string} label */
const requireString = (value, label) => {
  if (typeof value !== "string" || value.length === 0) {
    fail(`${label} is missing.`);
  }
  return value;
};

/** @param {unknown} value @param {string} label */
const requireObject = (value, label) => {
  if (!isObject(value)) fail(`${label} is invalid.`);
  return value;
};

/** @param {unknown} value @returns {readonly string[]} */
const requireStringArray = (value) => {
  if (!Array.isArray(value)) fail("A required string array is invalid.");
  /** @type {unknown[]} */
  const entries = value;
  return entries.map((entry) => {
    if (typeof entry !== "string") fail("A required string array is invalid.");
    return entry;
  });
};

/** @param {readonly string[]} actual @param {readonly string[]} expected */
const sameStrings = (actual, expected) =>
  actual.length === expected.length &&
  actual.every((entry, index) => entry === expected[index]);

/** @param {readonly unknown[]} testResults */
const collectAssertions = (testResults) =>
  testResults.flatMap((testResult) => {
    if (!isObject(testResult) || !Array.isArray(testResult.assertionResults)) {
      return [];
    }
    /** @type {unknown[]} */
    const assertions = testResult.assertionResults;
    return assertions.filter(isObject);
  });

/** @param {unknown} report */
const requireGreenReport = (report) => {
  if (
    !isObject(report) ||
    report.success !== true ||
    report.numFailedTests !== 0 ||
    report.numPassedTests !== 2 ||
    report.numPendingTests !== (codingEvidence ? 2 : 1) ||
    !Array.isArray(report.testResults)
  ) {
    fail("The real Codex test report is not the expected green bounded run.");
  }
  const assertions = collectAssertions(report.testResults);
  const requiredTestName = codingEvidence ? codingTestName : turnTestName;
  const passed = assertions.some(
    ({ fullName, status }) =>
      status === "passed" && fullName === requiredTestName,
  );
  const crashBlocked = assertions.some(
    ({ fullName, status }) =>
      status === "skipped" && fullName === crashTestName,
  );
  if (!passed || !crashBlocked) {
    fail("The real Codex report is missing the turn or blocked crash gate.");
  }
  return {
    activeNodeCrash: "blocked_strong_provider_unavailable",
    assertionsPassed: report.numPassedTests,
    assertionsSkipped: report.numPendingTests,
  };
};

/** @param {Record<string, unknown>} value @param {string} sourceRevision */
const requireSourceAndRelease = (value, sourceRevision) => {
  const commit = requireObject(value.commit, "The candidate source identity");
  const releaseEvidence = requireObject(
    value.release,
    "The candidate release projection",
  );
  if (
    commit.state !== "available" ||
    commit.value !== sourceRevision ||
    releaseEvidence.qualified !== false ||
    !sameStrings(
      requireStringArray(releaseEvidence.missingEvidence),
      missingReleaseEvidence,
    )
  ) {
    fail("The candidate source or release state is invalid.");
  }
};

/** @param {Record<string, unknown>} value */
const requireTurn = (value) => {
  const turn = requireObject(value.turn, "The candidate turn projection");
  const expectedEvents = codingEvidence ? codingEvents : lifecycleEvents;
  const expectedCodingResponse = Buffer.from("MAIA_BOUNDED_TASK_OK");
  const responseBytesValid = codingEvidence
    ? turn.responseBytes === expectedCodingResponse.byteLength &&
      turn.responseSha256 === sha256(expectedCodingResponse)
    : turn.responseBytes === 18;
  if (
    turn.state !== "completed" ||
    !responseBytesValid ||
    !sameStrings(requireStringArray(turn.eventTypes), expectedEvents)
  ) {
    fail("The candidate turn lifecycle is invalid.");
  }
  return turn.state;
};

/** @param {Record<string, unknown>} value */
const requireProcessAndRedaction = (value) => {
  const processEvidence = requireObject(
    value.processEvidence,
    "The candidate process projection",
  );
  const redaction = requireObject(
    value.redaction,
    "The candidate redaction projection",
  );
  const survivors = [
    processEvidence.firstSurvivors,
    processEvidence.secondSurvivors,
  ];
  if (
    survivors.some((entry) => !Array.isArray(entry) || entry.length > 0) ||
    processEvidence.sentinelPreserved !== true ||
    Object.values(redaction).some((entry) => entry !== false)
  ) {
    fail("The candidate cleanup or redaction evidence is invalid.");
  }
};

/** @param {Record<string, unknown>} signature */
const requireOfficialSignature = (signature) => {
  const codesign = requireObject(signature.codesign, "The codesign result");
  const verification = requireObject(
    signature.verification,
    "The codesign verification result",
  );
  const officialIdentity =
    requireStringArray(signature.authorities).includes(
      officialCodexAuthority,
    ) &&
    requireStringArray(signature.identifiers).includes(
      officialCodexIdentifier,
    ) &&
    requireStringArray(signature.teamIdentifiers).includes(
      officialCodexTeamIdentifier,
    );
  if (codesign.code !== 0 || verification.code !== 0 || !officialIdentity) {
    fail(
      "The candidate Codex signature is not the expected official identity.",
    );
  }
};

/** @param {Record<string, unknown>} value */
const requireCodex = (value) => {
  const codex = requireObject(value.codex, "The candidate Codex identity");
  const executable = requireObject(
    codex.executable,
    "The candidate Codex executable identity",
  );
  requireOfficialSignature(
    requireObject(codex.signature, "The candidate Codex signature identity"),
  );
  if (
    executable.sha256 !== env.MAIA_REAL_CODEX_SHA256 ||
    codex.version !== env.MAIA_REAL_CODEX_VERSION
  ) {
    fail("The candidate Codex identity differs from the explicit run input.");
  }
  return {
    name: requireString(executable.name, "The Codex artifact name"),
    retainedInArchive: false,
    sha256: requireString(executable.sha256, "The Codex artifact digest"),
    sizeBytes: executable.sizeBytes,
    version: requireString(codex.version, "The Codex version"),
  };
};

/** @param {unknown} value @param {string} label @param {boolean=} positive */
const requireAvailableMetric = (value, label, positive = true) => {
  const metric = requireObject(value, label);
  if (
    metric.state !== "available" ||
    metric.availableTrees !== 1 ||
    metric.unavailableTrees !== 0 ||
    typeof metric.maximumValue !== "number" ||
    metric.maximumValue < 0 ||
    (positive && metric.maximumValue === 0)
  ) {
    fail(`${label} is not an available non-zero observation.`);
  }
};

/** @param {unknown} value */
const requireCodingObservations = (value) => {
  const observations = requireObject(value, "The coding resource observations");
  [
    "cpuTimeMilliseconds",
    "fileDescriptorCount",
    "observedPeakRssBytes",
    "processCount",
    "rssBytes",
  ].forEach((name) => {
    requireAvailableMetric(observations[name], `The ${name} observation`);
  });
  requireAvailableMetric(
    observations.ioReadBytes,
    "The read I/O observation",
    false,
  );
  requireAvailableMetric(
    observations.ioWriteBytes,
    "The write I/O observation",
    false,
  );
  if (observations.treeCount !== 1) {
    fail("The coding observation tree count is invalid.");
  }
};

/** @param {Record<string, unknown>} resources */
const requireCodingResources = (resources) => {
  const capability = requireObject(
    resources.capability,
    "The coding resource capability",
  );
  const supervision = requireObject(
    resources.supervision,
    "The coding resource supervision",
  );
  requireCodingObservations(resources.observations);
  if (
    resources.activeTrees !== 1 ||
    capability.mode !== "macos_cooperative" ||
    capability.releaseQualified !== false ||
    supervision.trackedTrees !== 1 ||
    supervision.watcherFibers !== 1
  ) {
    fail("The bounded coding resource accounting is invalid.");
  }
};

/** @param {Record<string, unknown>} task */
const requireCodingArtifact = (task) => {
  const expectedFile = Buffer.from("MAIA_BOUNDED_TASK_OK\n");
  if (
    task.fileName !== "MAIA_BOUNDED_TASK.txt" ||
    task.fileBytes !== expectedFile.byteLength ||
    task.fileSha256 !== sha256(expectedFile) ||
    task.gitDiffCheck !== "passed" ||
    typeof task.diffBytes !== "number" ||
    task.diffBytes <= 0 ||
    task.diffBytes > 64 * 1024 ||
    typeof task.diffSha256 !== "string"
  ) {
    fail("The bounded coding artifact is invalid.");
  }
};

/** @param {Record<string, unknown>} value */
const requireCodingTask = (value) => {
  if (!codingEvidence) return;
  const task = requireObject(value.codingTask, "The coding task projection");
  const resources = requireObject(
    value.resourceAccounting,
    "The coding resource accounting projection",
  );
  requireCodingArtifact(task);
  requireCodingResources(resources);
  if (
    value.responseLossRecovered !== true ||
    value.sandboxMode !== "workspace-write"
  ) {
    fail("The bounded coding-task recovery policy is invalid.");
  }
  return {
    diffBytes: task.diffBytes,
    diffSha256: task.diffSha256,
    fileBytes: task.fileBytes,
    fileName: task.fileName,
    fileSha256: task.fileSha256,
    gitDiffCheck: task.gitDiffCheck,
    resourceAccounting: resources,
    responseLossRecovered: true,
    sandboxMode: "workspace-write",
  };
};

/** @param {unknown} candidate @param {string} sourceRevision */
const requireCandidate = (candidate, sourceRevision) => {
  const value = requireObject(candidate, "The real Codex evidence candidate");
  requireSourceAndRelease(value, sourceRevision);
  requireProcessAndRedaction(value);
  if (
    value.modelTurnCount !== 1 ||
    value.authorizationRestartVerified !== true
  ) {
    fail("Expected one model turn and restart-persisted authorization.");
  }
  if (!Array.isArray(value.artifacts) || value.artifacts.length !== 3) {
    fail("The candidate built-artifact set is incomplete.");
  }
  return {
    authorizationRevision: requireString(
      value.authorizationRevision,
      "The authorization revision",
    ),
    codex: requireCodex(value),
    completedAt: requireString(value.completedAt, "The completion time"),
    ...(codingEvidence ? { codingTask: requireCodingTask(value) } : {}),
    modelTurnCount: value.modelTurnCount,
    runtimeBindingSha256: requireString(
      value.runtimeBindingSha256,
      "The runtime binding digest",
    ),
    turnState: requireTurn(value),
  };
};

if (env.MAIA_REAL_CODEX_EVIDENCE !== "1") {
  fail("Real Codex evidence requires its explicit evidence gate.");
}
if (version !== "v24.19.0") {
  fail("Real Codex evidence requires Node 24.19.0.");
}
if (platform() !== "darwin" || arch() !== "arm64") {
  fail("Real Codex evidence requires Darwin arm64.");
}
requireString(env.MAIA_REAL_CODEX_SHA256, "The explicit Codex digest");
requireString(env.MAIA_REAL_CODEX_VERSION, "The explicit Codex version");
requireCleanSource();

const sourceRevision = git(["rev-parse", "HEAD"]);
const candidate = readJson(
  candidatePath,
  maximumEvidenceBytes,
  "The real Codex evidence candidate",
);
const report = readJson(
  reportPath,
  maximumReportBytes,
  "The real Codex test report",
);
const releaseManifest = readJson(
  releaseManifestPath,
  maximumEvidenceBytes,
  "The node release manifest",
);
const candidateSummary = requireCandidate(candidate.value, sourceRevision);
const testSummary = requireGreenReport(report.value);
const manifestValue = requireObject(
  releaseManifest.value,
  "The node release manifest",
);
const manifestRelease = requireObject(
  manifestValue.release,
  "The node release state",
);
if (
  manifestRelease.qualified !== false ||
  !sameStrings(
    requireStringArray(manifestRelease.missingEvidence),
    missingReleaseEvidence,
  )
) {
  fail("The built node release manifest must remain unqualified.");
}

const runId = randomUUID();
const archivePath = resolve(
  archiveRoot,
  `${codingEvidence ? "real-codex-coding" : "real-codex"}-${sourceRevision.slice(0, 7)}-${runId}`,
);
requireTrustedEvidencePath(archivePath, repositoryRoot, "The archive path");
mkdirSync(archivePath, { mode: 0o700, recursive: false });

/** @param {string} source @param {string=} archivedName */
const copyPrivate = (source, archivedName) => {
  const destination = resolve(archivePath, archivedName ?? basename(source));
  requireTrustedEvidencePath(
    destination,
    archivePath,
    `Archive destination ${basename(destination)}`,
  );
  const bytes = readStableRegularFile(
    source,
    maximumArtifactBytes,
    `Archive input ${basename(source)}`,
  );
  writeFileSync(destination, bytes, { flag: "wx", mode: 0o600 });
  return destination;
};

const candidateArtifacts = requireObject(
  candidate.value,
  "candidate",
).artifacts;
if (!Array.isArray(candidateArtifacts))
  fail("Candidate artifacts are invalid.");
const knownArtifactPaths = new Map([
  [
    "maia-node-turn-test.mjs",
    resolve(stagedArtifactRoot, "maia-node-turn-test.mjs"),
  ],
  [
    "maia-process-host-darwin-arm64",
    resolve(stagedArtifactRoot, "maia-process-host-darwin-arm64"),
  ],
  ["maia-turn-test.mjs", resolve(stagedArtifactRoot, "maia-turn-test.mjs")],
]);
const artifactPaths = candidateArtifacts.map((entry) => {
  const identity = requireObject(entry, "A candidate artifact identity");
  const name = requireString(identity.name, "A candidate artifact name");
  const source = knownArtifactPaths.get(name);
  if (source === undefined) fail(`Unexpected candidate artifact ${name}.`);
  const bytes = readStableRegularFile(
    source,
    maximumArtifactBytes,
    `Candidate artifact ${name}`,
  );
  if (
    bytes.byteLength !== identity.sizeBytes ||
    sha256(bytes) !== identity.sha256
  ) {
    fail(`The current ${name} identity differs from the candidate.`);
  }
  return copyPrivate(source);
});
const archivedCandidate = copyPrivate(
  candidatePath,
  codingEvidence
    ? "real-codex-coding-evidence.json"
    : "real-codex-evidence.json",
);
const archivedReleaseManifest = copyPrivate(releaseManifestPath);
const archivedReport = copyPrivate(reportPath);

const evidence = {
  activeNodeCrash: {
    provider: "linux-delegated-cgroup-v2",
    reason: "strong_provider_unavailable_on_darwin",
    state: "blocked",
  },
  artifactsRetained: artifactPaths.map((path) => basename(path)).sort(),
  authorizationRevision: candidateSummary.authorizationRevision,
  codex: candidateSummary.codex,
  completedAt: candidateSummary.completedAt,
  ...(codingEvidence ? { codingTask: candidateSummary.codingTask } : {}),
  executedArtifactClass: "source-built-test-entries",
  host: {
    architecture: arch(),
    cpuModel: cpus()[0]?.model ?? "unknown",
    hostname: hostname(),
    logicalCpuCount: cpus().length,
    memoryBytes: totalmem(),
    node: version,
    osRelease: release(),
    platform: platform(),
  },
  missingReleaseEvidence,
  modelTurnCount: candidateSummary.modelTurnCount,
  phase: "source_qualified",
  productEnabled: false,
  recordedAt: new Date().toISOString(),
  releaseQualified: false,
  runId,
  runtimeBindingSha256: candidateSummary.runtimeBindingSha256,
  schemaVersion: codingEvidence
    ? "maia.real-codex-coding-task-evidence/v1"
    : "maia.real-codex-current-source-evidence/v1",
  sourceRevision,
  test: testSummary,
  turnState: candidateSummary.turnState,
  verificationCommand: codingEvidence
    ? "pnpm --filter @maiaos/node test:real-codex-coding"
    : "pnpm --filter @maiaos/node test:real-codex",
};
const evidencePath = resolve(
  archivePath,
  codingEvidence
    ? "real-codex-coding-task.json"
    : "real-codex-current-source.json",
);
requireTrustedEvidencePath(evidencePath, archivePath, "The evidence output");
writeFileSync(evidencePath, `${JSON.stringify(evidence, undefined, 2)}\n`, {
  encoding: "utf8",
  mode: 0o600,
});

const files = [
  evidencePath,
  archivedCandidate,
  archivedReleaseManifest,
  archivedReport,
  ...artifactPaths,
]
  .map((path) => {
    const bytes = readStableRegularFile(
      path,
      maximumArtifactBytes,
      `Archived file ${basename(path)}`,
    );
    return {
      bytes: bytes.byteLength,
      name: basename(path),
      sha256: sha256(bytes),
    };
  })
  .sort((left, right) => left.name.localeCompare(right.name));
const archiveManifestPath = resolve(archivePath, "archive-manifest.json");
requireTrustedEvidencePath(
  archiveManifestPath,
  archivePath,
  "The archive manifest output",
);
writeFileSync(
  archiveManifestPath,
  `${JSON.stringify(
    {
      files,
      releaseQualified: false,
      runId,
      schemaVersion: codingEvidence
        ? "maia.real-codex-coding-task-archive/v1"
        : "maia.real-codex-current-source-archive/v1",
      sourceRevision,
    },
    undefined,
    2,
  )}\n`,
  { encoding: "utf8", mode: 0o600 },
);

stdout.write(
  `${JSON.stringify({
    activeNodeCrash: evidence.activeNodeCrash.state,
    archivePath: archivePath.slice(repositoryRoot.length + 1),
    codingTask: codingEvidence,
    evidenceSha256: sha256(
      readStableRegularFile(
        evidencePath,
        maximumEvidenceBytes,
        "The archived evidence",
      ),
    ),
    modelTurnCount: evidence.modelTurnCount,
    phase: evidence.phase,
    releaseQualified: false,
    runId,
    sourceRevision,
  })}\n`,
);
