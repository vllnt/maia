import { Buffer } from "node:buffer";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  constants,
  createReadStream,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { argv, env, stdout, version } from "node:process";
import { fileURLToPath, URL } from "node:url";

import { verifyReleaseManifest } from "../../../../scripts/lib/release/release-manifest-verifier.mjs";

const packageDirectory = fileURLToPath(new URL("../../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const manifestPath = resolve(
  packageDirectory,
  argv[2] ?? "dist/bin/maia-node.release.json",
);
const digestPattern = /^[0-9a-f]{64}$/u;
const maximumVouchedTargetBytes = 256 * 1024 * 1024;
const maximumExecutablePathBytes = 4096;
const codexExecutableEnvironment = "MAIA_DARWIN_G2_CODEX_EXECUTABLE";

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {string} path */
const workspacePath = (path) => {
  const resolved = resolve(repositoryRoot, path);
  if (!resolved.startsWith(`${repositoryRoot}${sep}`)) {
    throw new TypeError("The G2 evidence path leaves the repository.");
  }
  return resolved;
};

/** @param {string} path */
const sha256 = (path) =>
  new Promise((resolveDigest, reject) => {
    const digest = createHash("sha256");
    const stream = createReadStream(path, { highWaterMark: 64 * 1024 });
    stream.on("data", (chunk) => {
      digest.update(chunk);
    });
    stream.once("error", reject);
    stream.once("end", () => {
      resolveDigest(digest.digest("hex"));
    });
  });

/** @param {string} basename */
const executableOnPath = (basename) => {
  const executable = (env.PATH ?? "")
    .split(delimiter)
    .filter((directory) => directory !== "")
    .map((directory) => join(directory, basename))
    .map((candidate) => {
      try {
        accessSync(candidate, constants.X_OK);
        return realpathSync(candidate);
      } catch {
        return;
      }
    })
    .find((candidate) => candidate !== undefined);
  if (executable !== undefined) return executable;
  throw new Error(`The ${basename} executable is unavailable.`);
};

/** @param {string} environmentName @param {string} fallbackBasename */
const exactExecutablePath = (environmentName, fallbackBasename) => {
  const configured = env[environmentName];
  if (configured === undefined) return executableOnPath(fallbackBasename);
  if (
    !isAbsolute(configured) ||
    Buffer.byteLength(configured, "utf8") > maximumExecutablePathBytes
  ) {
    throw new TypeError(`The ${fallbackBasename} executable path is invalid.`);
  }
  try {
    accessSync(configured, constants.X_OK);
    return realpathSync(configured);
  } catch {
    throw new Error(`The ${fallbackBasename} executable is unavailable.`);
  }
};

/** @param {string} path */
const exactTarget = async (path) => {
  const metadata = statSync(path);
  if (
    !metadata.isFile() ||
    metadata.size <= 0 ||
    metadata.size > maximumVouchedTargetBytes
  ) {
    throw new Error("The G2 exact target exceeds the vouch-policy boundary.");
  }
  return {
    bytes: metadata.size,
    path,
    sha256: await sha256(path),
  };
};

if (platform() !== "darwin" || arch() !== "arm64") {
  throw new Error("G2 evidence requires a real darwin-arm64 host.");
}

const verification = verifyReleaseManifest(manifestPath, repositoryRoot);
const manifest = /** @type {unknown} */ (
  JSON.parse(readFileSync(manifestPath, "utf8"))
);
if (!isObject(manifest) || !Array.isArray(manifest.artifacts)) {
  throw new TypeError("The G2 release manifest is invalid.");
}
const helper = manifest.artifacts.find(
  (entry) => isObject(entry) && entry.role === "native-helper",
);
const application = manifest.artifacts.find(
  (entry) => isObject(entry) && entry.role === "application",
);
if (
  !isObject(helper) ||
  !isObject(application) ||
  typeof helper.path !== "string" ||
  typeof helper.sha256 !== "string" ||
  typeof helper.bytes !== "number" ||
  typeof application.path !== "string" ||
  typeof application.sha256 !== "string" ||
  typeof application.bytes !== "number" ||
  !digestPattern.test(helper.sha256) ||
  !digestPattern.test(application.sha256)
) {
  throw new TypeError("The G2 bound artifact identity is invalid.");
}

const helperPath = workspacePath(helper.path);
const buildMetadataPath = `${helperPath}.build.json`;
const buildMetadata = /** @type {unknown} */ (
  JSON.parse(readFileSync(buildMetadataPath, "utf8"))
);
if (
  !isObject(buildMetadata) ||
  buildMetadata.targetTriple !== "darwin-arm64" ||
  !isObject(buildMetadata.source) ||
  typeof buildMetadata.source.revision !== "string"
) {
  throw new TypeError("The G2 native build metadata is invalid.");
}

/** @param {string} name */
const sysctl = (name) =>
  execFileSync("/usr/sbin/sysctl", ["-n", name], {
    encoding: "utf8",
    maxBuffer: 16 * 1024,
  }).trim();

const evidence = {
  application: {
    bytes: application.bytes,
    path: application.path,
    sha256: application.sha256,
  },
  exactTargets: {
    codex: await exactTarget(
      exactExecutablePath(codexExecutableEnvironment, "codex"),
    ),
    git: await exactTarget("/usr/bin/git"),
  },
  helper: {
    bytes: helper.bytes,
    path: relative(dirname(manifestPath), helperPath).split(sep).join("/"),
    sha256: helper.sha256,
    targetTriple: buildMetadata.targetTriple,
  },
  host: {
    architecture: arch(),
    cpuModel: cpus()[0]?.model ?? "unavailable",
    logicalCpuCount: cpus().length,
    machineModel: sysctl("hw.model"),
    memoryBytes: totalmem(),
    node: version,
    osRelease: release(),
    platform: platform(),
  },
  manifest: {
    path: relative(repositoryRoot, manifestPath).split(sep).join("/"),
    ...verification,
  },
  matrix: [
    "stopped-before-registration",
    "exact-git-version",
    "exact-codex-version",
    "cooperative-leader-child-grandchild-cleanup",
    "manager-bounded-monitoring",
    "running-parent-control-eof",
    "bounded-output-pressure",
    "setsid-containment-lost-cleanup-unknown-manager-fence",
    "unrelated-sentinel-preservation",
  ],
  phase: "verified_inputs",
  schemaVersion: "maia.darwin-g2-evidence/v1",
  sourceRevision: buildMetadata.source.revision,
};

stdout.write(`${JSON.stringify(evidence)}\n`);
