import { arch, platform } from "node:os";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/standalone-executable.mjs";
import {
  inspectManagedPiWorkerArtifact,
  releaseIdentityOf,
} from "../dist/runtime/process/resource/launch/managed-pi-artifact.js";

import {
  buildLinuxProcessHost,
  linuxProcessHostTarget,
  placePrebuiltLinuxProcessHost,
} from "./build-linux-process-host.mjs";
import { buildDarwinProcessHost } from "./build-process-host.mjs";
import { buildWindowsProcessHost } from "./build-windows-process-host.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
const managedWorkerReleaseIdentity = releaseIdentityOf(
  inspectManagedPiWorkerArtifact({
    entryPath: resolve(
      repositoryRoot,
      "packages/agent/dist/managed-worker/main.js",
    ),
  }),
);
const localNativeTarget = () => {
  if (platform() === "darwin" && arch() === "arm64") return "darwin-arm64";
  if (platform() === "win32" && arch() === "x64") return "win32-x64";
  return linuxProcessHostTarget();
};
/**
 * A linux-x64 helper compiled on a Linux host; with it, any checkout bundles
 * a linux-x64 Node for `maia-node remote install` (docs/operations.md).
 */
const prebuiltLinuxProcessHost =
  process.env.MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST;
const nativeTarget =
  prebuiltLinuxProcessHost === undefined ? localNativeTarget() : "linux-x64";
const processHostBasename =
  nativeTarget === undefined
    ? undefined
    : `maia-process-host-${nativeTarget}${nativeTarget === "win32-x64" ? ".exe" : ""}`;
const processHostPath = resolve(
  packageDirectory,
  "dist/bin",
  processHostBasename ?? "maia-process-host-unavailable",
);
const missingNpmReleaseEvidence = [
  "npm-node-package-closure",
  "npm-node-tarball-integrity",
  "npm-registry-provenance",
  "npm-clean-install-boundary",
];
const missingDarwinReleaseEvidence = [
  "macos-hardened-runtime-helper-signature",
];
const missingLinuxReleaseEvidence = ["linux-helper-release-signature"];
const missingWindowsReleaseEvidence = [
  "windows-application-authenticode-signature",
  "windows-helper-authenticode-signature",
  "windows-installer-authenticode-signature",
  "windows-trusted-timestamp",
  "protected-install-boundary",
  "windows-real-boundary-hostile-matrix",
  "windows-msvc-runtime-license-review",
];
const buildNativeProcessHost = async () => {
  if (prebuiltLinuxProcessHost !== undefined) {
    return placePrebuiltLinuxProcessHost(
      prebuiltLinuxProcessHost,
      processHostPath,
    );
  }
  if (nativeTarget === "darwin-arm64") {
    return buildDarwinProcessHost(processHostPath);
  }
  if (nativeTarget === "win32-x64") {
    return buildWindowsProcessHost(processHostPath);
  }
  if (nativeTarget === "linux-x64") {
    return buildLinuxProcessHost(processHostPath);
  }
  return;
};
const nativeBuildMetadata = await buildNativeProcessHost();
const nativeMissingReleaseEvidence = {
  ["darwin-arm64"]: missingDarwinReleaseEvidence,
  ["linux-x64"]: missingLinuxReleaseEvidence,
  ["win32-x64"]: missingWindowsReleaseEvidence,
}[nativeTarget ?? "darwin-arm64"];
const nativeRuntimeNotice = {
  ["darwin-arm64"]:
    "No third-party compiler or runtime payload is bundled; the helper dynamically links only the Apple platform libraries recorded above.",
  ["linux-x64"]:
    "No third-party compiler or runtime payload is bundled; the helper dynamically links only the system C library recorded above.",
  ["win32-x64"]:
    "The source-only Windows candidate is linked with the static MSVC runtime; its redistribution/license review, signatures, protected installation, and real-boundary matrix remain explicitly unqualified. Dynamic system libraries are recorded above.",
};
const nativeArtifacts =
  nativeBuildMetadata === undefined
    ? []
    : [
        {
          artifactPath: processHostPath,
          buildMetadataPath: `${processHostPath}.build.json`,
          missingReleaseEvidence: nativeMissingReleaseEvidence,
          runtimeNotice: nativeRuntimeNotice[nativeTarget ?? "darwin-arm64"],
        },
      ];

await buildStandaloneExecutable({
  artifactName: "maia-node",
  commonJsRequireCompatibility: true,
  displayName: "Maia Node",
  embeddedDefineValues: Object.fromEntries([
    [
      "MAIA_NODE_PROCESS_HOST_BASENAME",
      nativeBuildMetadata?.artifact.path.split("/").at(-1),
    ],
    [
      "MAIA_NODE_PROCESS_HOST_PROTOCOL_VERSION",
      nativeBuildMetadata?.protocolVersion,
    ],
    ["MAIA_NODE_PROCESS_HOST_SHA256", nativeBuildMetadata?.artifact.sha256],
    ["MAIA_NODE_PROCESS_HOST_TARGET_TRIPLE", nativeBuildMetadata?.targetTriple],
    [
      "MAIA_NODE_MANAGED_PI_WORKER_CLOSURE_SHA256",
      managedWorkerReleaseIdentity.packageClosureSha256,
    ],
    [
      "MAIA_NODE_MANAGED_PI_WORKER_ENTRY_SHA256",
      managedWorkerReleaseIdentity.entrySha256,
    ],
    [
      "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_NAME",
      managedWorkerReleaseIdentity.packageName,
    ],
    [
      "MAIA_NODE_MANAGED_PI_WORKER_PACKAGE_VERSION",
      managedWorkerReleaseIdentity.packageVersion,
    ],
  ]),
  embeddedNodeVersionIdentifier: "MAIA_NODE_NODE_VERSION",
  embeddedVersionIdentifier: "MAIA_NODE_VERSION",
  entryPoint: "src/bin/maia-node.ts",
  generatorPath: "services/node/scripts/build-executable.mjs",
  legacyArtifacts: ["maia-node.js", "maia-node.js.map"],
  missingReleaseEvidence: missingNpmReleaseEvidence,
  nativeArtifacts,
  packageDirectory,
  packageVersionOverride: npmPackageVersionOverrideFromEnvironment(process.env),
  releaseManifestName: "maia-node.release.json",
  repositoryRoot,
});
