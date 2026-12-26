import console from "node:console";
import { copyFileSync, existsSync } from "node:fs";
import { arch, platform } from "node:os";
import { basename, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

import {
  releaseBuildFromEnvironment,
  sourceCommitFromEnvironment,
} from "../../../scripts/lib/release/release-build.mjs";
import {
  buildStandaloneExecutable,
  npmPackageVersionOverrideFromEnvironment,
} from "../../../scripts/lib/release/standalone-executable.mjs";
import { NODE_BUNDLE_FILES } from "../dist/bundle/index.js";
import {
  inspectManagedPiWorkerArtifact,
  releaseIdentityOf,
} from "../dist/runtime/process/resource/launch/artifacts/index.js";
import { serializeNativeProcessHosts } from "../dist/runtime/process/resource/native-host/artifact/release-identity.js";

import {
  buildLinuxProcessHost,
  linuxProcessHostTarget,
} from "./build-linux-process-host.mjs";
import { buildDarwinProcessHost } from "./build-process-host.mjs";
import { bundlePanel } from "./bundle/bundle-panel.mjs";
import { buildWindowsProcessHost } from "./process-host/build-windows-process-host.mjs";
import { planNativeProcessHosts } from "./process-host/native-host-plan.mjs";
import { placePrebuiltProcessHost } from "./process-host/prebuilt-process-host.mjs";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const repositoryRoot = resolve(packageDirectory, "../..");
/** A CI build runs before the release rewrites manifests, so it embeds the version the package will ship with. */
const packageVersionOverride = npmPackageVersionOverrideFromEnvironment(
  process.env,
);
const workspaceWorkerIdentity = releaseIdentityOf(
  inspectManagedPiWorkerArtifact({
    entryPath: resolve(
      repositoryRoot,
      "packages/agent/dist/managed-worker/main.js",
    ),
  }),
);
const managedWorkerReleaseIdentity = {
  ...workspaceWorkerIdentity,
  packageVersion:
    packageVersionOverride ?? workspaceWorkerIdentity.packageVersion,
};
const localNativeTarget = () => {
  if (platform() === "darwin" && arch() === "arm64") return "darwin-arm64";
  if (platform() === "win32" && arch() === "x64") return "win32-x64";
  return linuxProcessHostTarget();
};
/**
 * A linux-x64 helper compiled on a Linux host; with it, any checkout bundles
 * a linux-x64 Node for `maia-node remote install` (https://maia-os.vllnt.com/en/docs/operations). The
 * bundle then carries it beside the host this machine compiles.
 */
const prebuiltLinuxProcessHost =
  process.env.MAIA_NODE_PREBUILT_LINUX_PROCESS_HOST;
/**
 * A darwin-arm64 helper compiled on a macOS runner. A release built without
 * one ships the linux-x64 host alone; the variable is then unset or empty.
 */
const prebuiltDarwinProcessHost =
  process.env.MAIA_NODE_PREBUILT_DARWIN_PROCESS_HOST;
const missingNpmReleaseEvidence = [
  "npm-node-package-closure",
  "npm-node-tarball-integrity",
  "npm-registry-provenance",
  "npm-clean-install-boundary",
];
const nativeTargets = {
  ["darwin-arm64"]: {
    build: buildDarwinProcessHost,
    missingReleaseEvidence: ["macos-hardened-runtime-helper-signature"],
    runtimeNotice:
      "No third-party compiler or runtime payload is bundled; the helper dynamically links only the Apple platform libraries recorded above.",
  },
  ["linux-x64"]: {
    build: buildLinuxProcessHost,
    missingReleaseEvidence: ["linux-helper-release-signature"],
    runtimeNotice:
      "No third-party compiler or runtime payload is bundled; the helper dynamically links only the system C library recorded above.",
  },
  ["win32-x64"]: {
    build: buildWindowsProcessHost,
    missingReleaseEvidence: [
      "windows-application-authenticode-signature",
      "windows-helper-authenticode-signature",
      "windows-installer-authenticode-signature",
      "windows-trusted-timestamp",
      "protected-install-boundary",
      "windows-real-boundary-hostile-matrix",
      "windows-msvc-runtime-license-review",
    ],
    runtimeNotice:
      "The source-only Windows candidate is linked with the static MSVC runtime; its redistribution/license review, signatures, protected installation, and real-boundary matrix remain explicitly unqualified. Dynamic system libraries are recorded above.",
  },
};
/** @param {import("./process-host/native-host-plan.mjs").NativeHostBuild} planned */
const buildNativeProcessHost = async ({ prebuiltPath, target }) => {
  const artifactPath = resolve(
    packageDirectory,
    "dist/bin",
    `maia-process-host-${target}${target === "win32-x64" ? ".exe" : ""}`,
  );
  const { build, missingReleaseEvidence, runtimeNotice } =
    nativeTargets[target];
  const metadata =
    prebuiltPath === undefined
      ? await build(artifactPath)
      : await placePrebuiltProcessHost(prebuiltPath, artifactPath, target);
  return {
    artifact: {
      artifactPath,
      buildMetadataPath: `${artifactPath}.build.json`,
      missingReleaseEvidence,
      runtimeNotice,
    },
    identity: {
      basename: basename(metadata.artifact.path),
      protocolVersion: metadata.protocolVersion,
      sha256: metadata.artifact.sha256,
      targetTriple: metadata.targetTriple,
    },
  };
};
const releaseBuild = releaseBuildFromEnvironment(process.env);
// The panel is private, so the package carries its build beside the bundle,
// and the packages that build bundled join the Node's notices and SBOM. A
// release build without the panel fails here, before the slow native hosts.
const panelInputs = bundlePanel({
  outputDirectory: resolve(packageDirectory, "dist/bin"),
  panelBuild: resolve(repositoryRoot, "apps/panel/dist"),
  releaseBuild,
});
if (panelInputs === undefined) {
  console.log(
    "apps/panel/dist is not built: this Node package ships without the local panel and answers 404 on /panel/.",
  );
}
const nativeHosts = await Promise.all(
  planNativeProcessHosts({
    localTarget: localNativeTarget(),
    prebuiltDarwinProcessHost,
    prebuiltLinuxProcessHost,
  }).map(buildNativeProcessHost),
);

await buildStandaloneExecutable({
  artifactName: "maia-node",
  bundledInputs: panelInputs ?? [],
  commonJsRequireCompatibility: true,
  displayName: "Maia Node",
  embeddedDefineValues: Object.fromEntries([
    ["MAIA_NODE_COMMIT", sourceCommitFromEnvironment(process.env)],
    [
      "MAIA_NODE_PROCESS_HOSTS",
      serializeNativeProcessHosts(nativeHosts.map(({ identity }) => identity)),
    ],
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
  // Playwright loads its own files and driver at run time; it stays a
  // package dependency and the Node imports it on the first browser.open.
  external: ["playwright-core"],
  generatorPath: "services/node/scripts/build-executable.mjs",
  launcher: "scripts/bundle/maia-node-launcher.mjs",
  legacyArtifacts: ["maia-node.js", "maia-node.js.map"],
  missingReleaseEvidence: missingNpmReleaseEvidence,
  nativeArtifacts: nativeHosts.map(({ artifact }) => artifact),
  packageDirectory,
  packageVersionOverride,
  ...(panelInputs === undefined ? {} : { panelDirectory: "dist/bin/panel" }),
  releaseBuild,
  releaseManifestName: "maia-node.release.json",
  repositoryRoot,
});

/**
 * The model proxy, a separate executable with its own notices and SBOM. The
 * Node starts one beside its bundle for each proxied gateway Session.
 */
await buildStandaloneExecutable({
  artifactName: "maia-model-proxy",
  commonJsRequireCompatibility: true,
  displayName: "Maia model proxy",
  embeddedVersionIdentifier: "MAIA_MODEL_PROXY_VERSION",
  entryPoint: "src/bin/maia-model-proxy.ts",
  generatorPath: "services/node/scripts/build-executable.mjs",
  legacyArtifacts: ["maia-model-proxy.js", "maia-model-proxy.js.map"],
  packageDirectory,
  packageVersionOverride,
  releaseBuild,
  repositoryRoot,
});

/**
 * The worker MCP server is the CLI's `mcp --worker`, so the package carries
 * the CLI bundle the same build made, with its notices and SBOM, beside its
 * own: the Node runs that file and never depends on `@maiaos/cli` at run
 * time. The bundle needs nothing installed beside it: its two external
 * imports are dynamic and `mcp --worker` reaches neither.
 */
const CLI_BUNDLE_FILES = ["maia.mjs", "maia.NOTICES.txt", "maia.cdx.json"];
const cliBuild = resolve(repositoryRoot, "apps/cli/dist/bin");
const missingCliFiles = CLI_BUNDLE_FILES.filter(
  (name) => !existsSync(resolve(cliBuild, name)),
);
if (missingCliFiles.length > 0) {
  throw new Error(
    `apps/cli/dist/bin lacks ${missingCliFiles.join(", ")}: build @maiaos/cli first.`,
  );
}
CLI_BUNDLE_FILES.forEach((name) => {
  copyFileSync(
    resolve(cliBuild, name),
    resolve(packageDirectory, "dist/bin", name),
  );
});

const missingBundleFiles = Object.values(NODE_BUNDLE_FILES).filter(
  (name) => !existsSync(resolve(packageDirectory, "dist/bin", name)),
);
if (missingBundleFiles.length > 0) {
  throw new Error(
    `The build did not write ${missingBundleFiles.join(" and ")}.`,
  );
}
