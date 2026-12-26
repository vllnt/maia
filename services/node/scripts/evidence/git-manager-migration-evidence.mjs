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

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = resolve(packageRoot, "../..");
const archiveRoot = resolve(repositoryRoot, ".artifacts/benchmarks");
const reportPath = resolve(archiveRoot, "git-manager-migration-vitest.json");
const releaseManifestPath = resolve(
  packageRoot,
  "dist/bin/maia-node.release.json",
);
const inspectorSourcePath = resolve(
  packageRoot,
  "src/project-workspace/repository/inspector.ts",
);
const systemGitPath = "/usr/bin/git";
const maximumReportBytes = 1024 * 1024;
const nativeTestFile =
  "src/runtime/process/resource/resource.integration.test.ts";
const inspectorTestFile = "src/project-workspace/repository/inspector.test.ts";
const requiredTests = [
  {
    file: "src/runtime/process/resource/layers/posix-source-candidate-layer.integration.test.ts",
    fullName:
      "Git ProcessResourceManager migration runs RepositoryInspector through the E2 system-Git source composition and rejects hostile roots",
    gate: "ordinary-e2-consumer-composition",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host keeps the exact target stopped until durable PREPARED registration",
    gate: "prepared-before-start",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host reports cleanup_unknown when a known descendant escapes its group",
    gate: "intentional-escape-cleanup-unknown",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host fences manager authority after a real escaped descendant",
    gate: "cleanup-unknown-manager-fence",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host rejects target replacement after PREPARED and before START",
    gate: "target-replacement-denial",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host rejects owner, digest, generic-target, and symlink vouch mismatches",
    gate: "exact-vouch-policy-denial",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host kills a stopped target when the control channel closes before START",
    gate: "control-eof-before-start",
  },
  {
    file: nativeTestFile,
    fullName:
      "darwin-arm64 native process host bounds output pressure and terminates the producer",
    gate: "native-output-pressure",
  },
  {
    file: "src/runtime/process/resource/layers/posix-source-candidate-layer.test.ts",
    fullName:
      "Darwin H2 process-resource source candidate verifies the helper and denies a non-Git target before helper launch",
    gate: "non-git-default-deny",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector inspects a real Git root and reports bounded dirty state",
    gate: "real-git-inspection",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector rejects nested directories, unborn repositories, and symbolic roots",
    gate: "hostile-root-denial",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector rejects a repository root generation replaced after inspection",
    gate: "repository-generation-fence",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector does not execute a repository-configured filesystem monitor",
    gate: "repository-config-execution-denial",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector reaps a Git process after bounded output is exceeded",
    gate: "bounded-output-cleanup",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector returns cleanup_unknown as a typed Git inspection failure without a finalizer defect",
    gate: "typed-cleanup-unknown",
  },
  {
    file: inspectorTestFile,
    fullName:
      "RepositoryInspector interrupts and reaps a real Git process before returning",
    gate: "interruption-cleanup",
  },
  {
    file: "src/application/run-desktop-node.test.ts",
    fullName:
      "composes the verified H2 and E2 source layer in an ordinary node without launching a consumer",
    gate: "ordinary-node-source-composition",
  },
];

/** @param {string} message @returns {never} */
function fail(message) {
  throw new Error(message);
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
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
      "Git manager migration evidence requires a clean tracked source tree.",
    );
  }
  const untracked = git(["status", "--porcelain=v1", "--untracked-files=all"])
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("?? .pi/"));
  if (untracked.length > 0) {
    fail("Git manager migration evidence rejects untracked source inputs.");
  }
};

/**
 * @param {string} path
 * @param {number} maximumBytes
 * @param {string} label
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

/** @param {unknown} testResult */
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
    fail("The Git manager migration test report is not green.");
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
    fail("The Git manager migration report is missing a required gate.");
  }
  return report.numPassedTests;
};

/** @param {unknown} manifest @param {string} role */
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
    typeof entry.sha256 !== "string"
  ) {
    fail(`The ${role} release artifact is missing.`);
  }
  return { bytes: entry.bytes, path: entry.path, sha256: entry.sha256 };
};

/** @param {unknown} manifest @param {string} role */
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

const inspectSystemGit = () => {
  const metadata = statSync(systemGitPath, { bigint: true });
  const bytes = readFileSync(systemGitPath);
  const gitVersion = execFileSync(systemGitPath, ["--version"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024,
    timeout: 5000,
  }).trim();
  if (
    !metadata.isFile() ||
    bytes.byteLength === 0 ||
    !gitVersion.startsWith("git version ")
  ) {
    fail("The exact system Git identity is unavailable.");
  }
  return {
    bytes: bytes.byteLength,
    device: metadata.dev.toString(),
    inode: metadata.ino.toString(),
    path: systemGitPath,
    sha256: sha256(bytes),
    version: gitVersion.slice("git version ".length),
  };
};

const inspectConsumerSource = () => {
  const bytes = readFileSync(inspectorSourcePath);
  const source = bytes.toString("utf8");
  if (
    source.includes("node:child_process") ||
    source.includes("process.kill") ||
    source.includes("/bin/ps") ||
    !source.includes("manager.spawn(")
  ) {
    fail(
      "RepositoryInspector does not exclusively use ProcessResourceManager.",
    );
  }
  return { bytes: bytes.byteLength, sha256: sha256(bytes) };
};

if (env.MAIA_GIT_MANAGER_MIGRATION_EVIDENCE !== "1") {
  fail("Git manager migration evidence requires its explicit evidence gate.");
}
if (version !== "v24.22.1") {
  fail("Git manager migration evidence requires Node 24.22.1.");
}
if (platform() !== "darwin" || arch() !== "arm64") {
  fail("Git manager migration evidence requires Darwin arm64.");
}
requireCleanSource();

const sourceRevision = git(["rev-parse", "HEAD"]);
const report = readJson(
  reportPath,
  maximumReportBytes,
  "The Git manager migration test report",
);
const assertionsPassed = requireGreenReport(report.value);
const releaseManifest = readJson(
  releaseManifestPath,
  256 * 1024,
  "The node release manifest",
);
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
const application = releaseArtifact(releaseManifest.value, "application");
const helper = releaseArtifact(releaseManifest.value, "native-helper");
const systemGit = inspectSystemGit();
const consumerSource = inspectConsumerSource();
const runId = randomUUID();
const archivePath = resolve(
  archiveRoot,
  `git-manager-migration-${sourceRevision.slice(0, 7)}-${runId}`,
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
const archivedInspectorSource = copyPrivate(inspectorSourcePath);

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
    repositoryInspectorSource: {
      archivedAs: basename(archivedInspectorSource),
      ...consumerSource,
    },
    testReport: {
      archivedAs: basename(archivedReport),
      assertionsPassed,
      bytes: report.bytes.byteLength,
      sha256: sha256(report.bytes),
    },
  },
  consumerMigrated: "repository-inspection",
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
  missingReleaseEvidence: releaseManifest.value.release.missingEvidence,
  phase: "source_qualified",
  productEnabled: false,
  recordedAt: new Date().toISOString(),
  releaseQualified: false,
  runId,
  schemaVersion: "maia.git-manager-migration-evidence/v1",
  sourceRevision,
  systemGit,
  verificationCommand: "pnpm --filter @maiaos/node test:git-manager-migration",
};
const evidencePath = resolve(
  archivePath,
  "git-manager-migration-evidence.json",
);
writeFileSync(evidencePath, `${JSON.stringify(evidence, undefined, 2)}\n`, {
  encoding: "utf8",
  mode: 0o600,
});

const files = [
  evidencePath,
  archivedApplication,
  archivedHelper,
  archivedInspectorSource,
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
      schemaVersion: "maia.git-manager-migration-archive/v1",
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
