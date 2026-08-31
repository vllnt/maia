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
import { basename, resolve } from "node:path";
import { env, stdout, version } from "node:process";
import { fileURLToPath, URL } from "node:url";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageRoot, "../..");
const archiveRoot = resolve(repositoryRoot, ".artifacts/benchmarks");
const reportPath = resolve(archiveRoot, "codex-manager-migration-vitest.json");
const releaseManifestPath = resolve(
  packageRoot,
  "dist/bin/maia-node.release.json",
);
const maximumReportBytes = 1024 * 1024;
const darwinConsumerTestFile =
  "src/runtime/process/resource/darwin-native-host.integration.test.ts";
const authorizationManagerTestFile =
  "src/runtime/process/resource/integration-authorization-manager.test.ts";
const requiredTests = [
  {
    file: darwinConsumerTestFile,
    fullName:
      "darwin-arm64 native process host runs the Git fixture and durably authorized Codex consumers through the native manager",
    gate: "durable-consumer-lifecycle",
  },
  {
    file: darwinConsumerTestFile,
    fullName:
      "darwin-arm64 native process host terminates identity-bound Codex descendants across process groups without touching an unrelated process",
    gate: "identity-bound-descendant-cleanup",
  },
  {
    file: darwinConsumerTestFile,
    fullName:
      "darwin-arm64 native process host rejects target replacement after PREPARED and before START",
    gate: "replacement-denial",
  },
  {
    file: darwinConsumerTestFile,
    fullName:
      "darwin-arm64 native process host cleans a running cooperative tree after parent control EOF",
    gate: "control-eof-cleanup",
  },
  {
    file: authorizationManagerTestFile,
    fullName:
      "codex integration authorization manager fails closed before base manager spawn when no authorization exists",
    gate: "authorization-default-deny",
  },
  {
    file: authorizationManagerTestFile,
    fullName:
      "codex integration authorization manager denies pre-start when revocation wins dispatching race",
    gate: "revocation-before-start",
  },
  {
    file: authorizationManagerTestFile,
    fullName:
      "codex integration authorization manager recovery fences denied START permits to cleanup_unknown on restart",
    gate: "restart-cleanup-unknown-fence",
  },
  {
    file: "src/harness/codex/session-service.interrupt.test.ts",
    fullName:
      "Codex session interruptRunningTurn routes the official interrupt to the exact live session and turn",
    gate: "exact-turn-interruption",
  },
  {
    file: "src/application/run-desktop-node.test.ts",
    fullName:
      "composes the verified H2 and E2 source layer in an ordinary node without launching a consumer",
    gate: "ordinary-source-composition",
  },
];

/**
 * @param {string} message
 * @returns {never}
 */
const fail = (message) => {
  throw new Error(message);
};

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {import("node:crypto").BinaryLike} bytes */
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {readonly string[]} arguments_ */
const git = (arguments_) =>
  execFileSync("git", arguments_, {
    cwd: repositoryRoot,
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  }).trim();

const requireCleanSource = () => {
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
      "Codex manager migration evidence requires a clean tracked source tree.",
    );
  }
  const untracked = git(["status", "--porcelain=v1", "--untracked-files=all"])
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("?? .pi/"));
  if (untracked.length > 0) {
    fail("Codex manager migration evidence rejects untracked source inputs.");
  }
};

/**
 * @param {string} path
 * @param {number} maximumBytes
 * @param {string} label
 * @returns {{ readonly bytes: import("node:buffer").Buffer; readonly value: unknown }}
 */
const readJson = (path, maximumBytes, label) => {
  const metadata = statSync(path);
  if (
    !metadata.isFile() ||
    metadata.size <= 0 ||
    metadata.size > maximumBytes
  ) {
    fail(`${label} has an invalid size.`);
  }
  const bytes = readFileSync(path);
  return { bytes, value: JSON.parse(bytes.toString("utf8")) };
};

/**
 * @param {unknown} testResult
 * @returns {readonly { readonly file: string; readonly fullName: string }[]}
 */
const passedAssertions = (testResult) => {
  if (
    !isObject(testResult) ||
    typeof testResult.name !== "string" ||
    !Array.isArray(testResult.assertionResults)
  ) {
    return [];
  }
  const file = testResult.name;
  return testResult.assertionResults.flatMap((assertion) =>
    isObject(assertion) &&
    assertion.status === "passed" &&
    typeof assertion.fullName === "string"
      ? [{ file, fullName: assertion.fullName }]
      : [],
  );
};

/** @param {unknown} report */
const requireGreenReport = (report) => {
  if (
    !isObject(report) ||
    report.success !== true ||
    report.numFailedTests !== 0 ||
    typeof report.numPassedTests !== "number" ||
    !Array.isArray(report.testResults)
  ) {
    fail("The Codex manager migration test report is not green.");
  }
  const passedTests = report.testResults.flatMap(passedAssertions);
  if (
    !requiredTests.every((required) =>
      passedTests.some(
        (passed) =>
          passed.file.endsWith(`/${required.file}`) &&
          passed.fullName === required.fullName,
      ),
    )
  ) {
    fail("The Codex manager migration report is missing a required gate.");
  }
  return report.numPassedTests;
};

/**
 * @param {unknown} manifest
 * @param {string} role
 */
const releaseArtifactEntry = (manifest, role) => {
  if (!isObject(manifest) || !Array.isArray(manifest.artifacts)) {
    fail("The node release manifest is invalid.");
  }
  const entry = manifest.artifacts.find(
    (candidate) => isObject(candidate) && candidate.role === role,
  );
  if (
    !isObject(entry) ||
    typeof entry.bytes !== "number" ||
    typeof entry.path !== "string" ||
    typeof entry.role !== "string" ||
    typeof entry.sha256 !== "string"
  ) {
    fail(`The ${role} release artifact is missing.`);
  }
  return {
    bytes: entry.bytes,
    path: entry.path,
    role: entry.role,
    sha256: entry.sha256,
  };
};

/**
 * @param {unknown} manifest
 * @param {string} role
 * @returns {{ readonly bytes: import("node:buffer").Buffer; readonly identity: { readonly bytes: number; readonly path: string; readonly role: string; readonly sha256: string }; readonly path: string }}
 */
const releaseArtifact = (manifest, role) => {
  const identity = releaseArtifactEntry(manifest, role);
  const path = resolve(repositoryRoot, identity.path);
  const bytes = readFileSync(path);
  if (
    bytes.byteLength !== identity.bytes ||
    sha256(bytes) !== identity.sha256
  ) {
    fail(`The ${role} release artifact identity does not match its manifest.`);
  }
  return { bytes, identity, path };
};

if (env.MAIA_CODEX_MANAGER_MIGRATION_EVIDENCE !== "1") {
  fail("Codex manager migration evidence requires its explicit evidence gate.");
}
if (version !== "v24.19.0") {
  fail("Codex manager migration evidence requires Node 24.19.0.");
}
if (platform() !== "darwin" || arch() !== "arm64") {
  fail("Codex manager migration evidence requires Darwin arm64.");
}
requireCleanSource();

const sourceRevision = git(["rev-parse", "HEAD"]);
const report = readJson(
  reportPath,
  maximumReportBytes,
  "The Codex manager migration test report",
);
const assertionsPassed = requireGreenReport(report.value);
const releaseManifest = readJson(
  releaseManifestPath,
  256 * 1024,
  "The node release manifest",
);
const releaseState = (() => {
  if (
    !isObject(releaseManifest.value) ||
    !isObject(releaseManifest.value.release) ||
    releaseManifest.value.release.qualified !== false ||
    !Array.isArray(releaseManifest.value.release.missingEvidence) ||
    !releaseManifest.value.release.missingEvidence.every(
      (entry) => typeof entry === "string",
    )
  ) {
    fail("The node release manifest must remain unqualified.");
  }
  return {
    missingEvidence: releaseManifest.value.release.missingEvidence,
  };
})();
const application = releaseArtifact(releaseManifest.value, "application");
const helper = releaseArtifact(releaseManifest.value, "native-helper");

const runId = randomUUID();
const archivePath = resolve(
  archiveRoot,
  `codex-manager-migration-${sourceRevision.slice(0, 7)}-${runId}`,
);
mkdirSync(archivePath, { mode: 0o700, recursive: false });
/** @param {string} source */
const copyPrivate = (source) => {
  const destination = resolve(archivePath, basename(source));
  copyFileSync(source, destination);
  chmodSync(destination, 0o600);
  return destination;
};
const archivedApplication = copyPrivate(application.path);
const archivedHelper = copyPrivate(helper.path);
const archivedReport = copyPrivate(reportPath);
const archivedReleaseManifest = copyPrivate(releaseManifestPath);

const evidence = {
  artifacts: {
    application: {
      archivedAs: basename(archivedApplication),
      bytes: application.bytes.byteLength,
      path: application.identity.path,
      sha256: application.identity.sha256,
    },
    nativeHelper: {
      archivedAs: basename(archivedHelper),
      bytes: helper.bytes.byteLength,
      path: helper.identity.path,
      sha256: helper.identity.sha256,
    },
    releaseManifest: {
      archivedAs: basename(archivedReleaseManifest),
      bytes: releaseManifest.bytes.byteLength,
      sha256: sha256(releaseManifest.bytes),
    },
    testReport: {
      archivedAs: basename(archivedReport),
      assertionsPassed,
      bytes: report.bytes.byteLength,
      sha256: sha256(report.bytes),
    },
  },
  consumersMigrated: ["codex-probe", "codex-session"],
  gates: requiredTests.map(({ gate }) => gate).sort(),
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
  missingReleaseEvidence: releaseState.missingEvidence,
  modelRuntimeUsed: false,
  modelTurns: 0,
  phase: "source_qualified",
  productEnabled: false,
  recordedAt: new Date().toISOString(),
  releaseQualified: false,
  runId,
  schemaVersion: "maia.codex-manager-migration-evidence/v1",
  sourceRevision,
  syntheticTurnExercised: true,
  verificationCommand:
    "pnpm --filter @maiaos/node test:codex-manager-migration",
};
const evidencePath = resolve(
  archivePath,
  "codex-manager-migration-evidence.json",
);
writeFileSync(evidencePath, `${JSON.stringify(evidence, undefined, 2)}\n`, {
  encoding: "utf8",
  mode: 0o600,
});

const files = [
  evidencePath,
  archivedApplication,
  archivedHelper,
  archivedReleaseManifest,
  archivedReport,
]
  .map((path) => {
    const bytes = readFileSync(path);
    return {
      bytes: bytes.byteLength,
      name: basename(path),
      sha256: sha256(bytes),
    };
  })
  .sort((left, right) => left.name.localeCompare(right.name));
const archiveManifestPath = resolve(archivePath, "archive-manifest.json");
writeFileSync(
  archiveManifestPath,
  `${JSON.stringify(
    {
      files,
      releaseQualified: false,
      runId,
      schemaVersion: "maia.codex-manager-migration-archive/v1",
      sourceRevision,
    },
    undefined,
    2,
  )}\n`,
  { encoding: "utf8", mode: 0o600 },
);

stdout.write(
  `${JSON.stringify({
    archivePath: archivePath.slice(repositoryRoot.length + 1),
    evidenceSha256: sha256(readFileSync(evidencePath)),
    phase: evidence.phase,
    releaseQualified: false,
    runId,
    sourceRevision,
  })}\n`,
);
