import { copyFile, cp, mkdir, readFile, symlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import * as Predicate from "effect/Predicate";
import { build } from "esbuild";

import {
  embeddedManagedPiWorkerDefines,
  inspectManagedPiWorkerArtifact,
  releaseIdentityOf,
} from "../../runtime/process/resource/launch/index.js";
import {
  embeddedNativeProcessHostDefines,
  type NativeProcessHostReleaseIdentity,
  validateNativeProcessHostReleaseIdentity,
} from "../../runtime/process/resource/native-host/artifact/index.js";

import {
  createOwnedTurnTestBinariesDirectory,
  disposeOwnedTurnTestBinaries,
  inspectOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
} from "./built-session-temporary-lifecycle.js";

const MAX_ARTIFACT_PATH_BYTES = 4096;

const AGENT_PACKAGE_PATH = fileURLToPath(
  new URL("../../../../../packages/agent/", import.meta.url),
);

const builtArtifactPath = (
  environmentKey: string,
  fallback: string,
): string => {
  const override = process.env[environmentKey];
  if (override === undefined) return fallback;
  if (
    !isAbsolute(override) ||
    Buffer.byteLength(override, "utf8") > MAX_ARTIFACT_PATH_BYTES
  ) {
    throw new TypeError(`The ${environmentKey} test artifact path is invalid.`);
  }
  return override;
};

export const BUILT_SESSION_NODE_BIN_PATH = builtArtifactPath(
  "MAIA_BUILT_SESSION_NODE_BIN_PATH",
  fileURLToPath(new URL("../../../dist/bin/maia-node.mjs", import.meta.url)),
);

const TEST_CLI_ENTRY_PATH = fileURLToPath(
  new URL(
    "../../../../../apps/cli/scripts/testing/turn-source-candidate-cli-entry.mjs",
    import.meta.url,
  ),
);

const TEST_NODE_ENTRY_PATH = fileURLToPath(
  new URL(
    "../../../scripts/testing/turn-source-candidate-node-entry.mjs",
    import.meta.url,
  ),
);

let testExecutableBuild:
  | Promise<{
      readonly cliBinPath: string;
      readonly nodeBinPath: string;
      readonly root: string;
    }>
  | undefined;

/**
 * The agent package stays external to the test executables, so the bundler
 * inlines each export they load from the built package. `playwright-core`
 * stays external as in the Node's own bundle: the browser host imports it
 * on a Session's first browser open. The CLI reads
 * config.toml through the config export before a Node-backed command.
 */
const AGENT_EXPORT_ALIASES = {
  ["@maiaos/agent/config"]: join(AGENT_PACKAGE_PATH, "dist/config/index.js"),
  ["@maiaos/agent/managed-worker/protocol"]: join(
    AGENT_PACKAGE_PATH,
    "dist/managed-worker/protocol.js",
  ),
};

const buildTestExecutable = async (
  entryPoint: string,
  outfile: string,
  define?: Readonly<Record<string, string>>,
): Promise<void> => {
  await build({
    alias: AGENT_EXPORT_ALIASES,
    banner: {
      js: 'import { createRequire as __maiaCreateRequire } from "node:module"; const require = __maiaCreateRequire(import.meta.url);',
    },
    bundle: true,
    ...(define === undefined ? {} : { define }),
    entryPoints: [entryPoint],
    external: ["@maiaos/agent", "playwright-core"],
    format: "esm",
    logLevel: "silent",
    outfile,
    platform: "node",
    target: "node24",
  });
};

export const buildTurnSourceCandidateTestCli = (
  outfile: string,
): Promise<void> => buildTestExecutable(TEST_CLI_ENTRY_PATH, outfile);

const nativeProcessHostIdentities = async (): Promise<
  readonly NativeProcessHostReleaseIdentity[]
> => {
  if (process.platform !== "darwin" || process.arch !== "arm64") return [];
  const hostBasename = "maia-process-host-darwin-arm64";
  const metadataPath = join(
    dirname(BUILT_SESSION_NODE_BIN_PATH),
    `${hostBasename}.build.json`,
  );
  const parsed = JSON.parse(await readFile(metadataPath, "utf8")) as unknown;
  if (
    !Predicate.isObject(parsed) ||
    !Predicate.isObject(parsed.artifact) ||
    typeof parsed.artifact.path !== "string" ||
    typeof parsed.artifact.sha256 !== "string" ||
    typeof parsed.protocolVersion !== "number" ||
    typeof parsed.targetTriple !== "string"
  ) {
    throw new TypeError("The built native process-host metadata is invalid.");
  }
  return [
    validateNativeProcessHostReleaseIdentity({
      basename: basename(parsed.artifact.path),
      protocolVersion: parsed.protocolVersion,
      sha256: parsed.artifact.sha256,
      targetTriple: parsed.targetTriple,
    }),
  ];
};

export const removeCreatedTemporaryQuietly = async (
  path: string,
): Promise<void> => {
  try {
    await removeOwnedBuiltSessionTemporary(path);
  } catch {
    // Never mask the original start, readiness, or executable-build error.
  }
};

const copyManagedPiWorkerTestPackage = async (
  binariesRoot: string,
): Promise<void> => {
  const packageRoot = join(binariesRoot, "node_modules", "@maiaos", "agent");
  await mkdir(packageRoot, { mode: 0o700, recursive: true });
  await Promise.all([
    // Copied entry modules use the package's installed dependencies.
    symlink(
      join(AGENT_PACKAGE_PATH, "node_modules"),
      join(packageRoot, "node_modules"),
      "dir",
    ),
    copyFile(
      join(AGENT_PACKAGE_PATH, "package.json"),
      join(packageRoot, "package.json"),
    ),
    copyFile(
      join(AGENT_PACKAGE_PATH, "README.md"),
      join(packageRoot, "README.md"),
    ),
    cp(join(AGENT_PACKAGE_PATH, "dist"), join(packageRoot, "dist"), {
      recursive: true,
    }),
  ]);
};

const managedPiWorkerTestIdentity = () =>
  releaseIdentityOf(
    inspectManagedPiWorkerArtifact({
      entryPath: join(AGENT_PACKAGE_PATH, "dist/managed-worker/main.js"),
    }),
  );

const populateTurnSourceCandidateTestExecutables = async (
  root: string,
): Promise<{
  readonly cliBinPath: string;
  readonly nodeBinPath: string;
  readonly root: string;
}> => {
  const cliBinPath = join(root, "maia-turn-test.mjs");
  const nodeBinPath = join(root, "maia-node-turn-test.mjs");
  const identities = await nativeProcessHostIdentities();
  const managedPiIdentity = managedPiWorkerTestIdentity();
  await Promise.all([
    buildTurnSourceCandidateTestCli(cliBinPath),
    copyManagedPiWorkerTestPackage(root),
    buildTestExecutable(TEST_NODE_ENTRY_PATH, nodeBinPath, {
      ...embeddedManagedPiWorkerDefines(managedPiIdentity),
      ...embeddedNativeProcessHostDefines(identities),
    }),
    ...identities.map(({ basename: hostBasename }) =>
      copyFile(
        join(dirname(BUILT_SESSION_NODE_BIN_PATH), hostBasename),
        join(root, hostBasename),
      ),
    ),
  ]);
  return { cliBinPath, nodeBinPath, root };
};

const buildTurnSourceCandidateTestExecutables = async (): Promise<{
  readonly cliBinPath: string;
  readonly nodeBinPath: string;
  readonly root: string;
}> => {
  const root = await createOwnedTurnTestBinariesDirectory();
  try {
    return await populateTurnSourceCandidateTestExecutables(root);
  } catch (error) {
    await removeCreatedTemporaryQuietly(root);
    throw error;
  }
};

export const turnSourceCandidateTestExecutables = (): Promise<{
  readonly cliBinPath: string;
  readonly nodeBinPath: string;
  readonly root: string;
}> => {
  if (testExecutableBuild === undefined) {
    testExecutableBuild = buildTurnSourceCandidateTestExecutables().then(
      (value) => value,
      (error: unknown) => {
        testExecutableBuild = undefined;
        throw error;
      },
    );
  }
  return testExecutableBuild;
};

export const disposeTurnSourceCandidateTestExecutables =
  async (): Promise<void> => {
    const cached = testExecutableBuild;
    if (cached === undefined) return;
    const resolved = await cached;
    const owned = inspectOwnedBuiltSessionTemporary(resolved.root);
    if (owned !== undefined && !owned.removed) {
      await disposeOwnedTurnTestBinaries(resolved.root);
    }
    testExecutableBuild = undefined;
  };
