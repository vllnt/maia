import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  symlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";
import { connectNodeApi } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { build } from "esbuild";
import { afterAll, afterEach, describe } from "vitest";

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
  builtNodeHeadroomEnvironment,
  writeUncachedNodeHome,
} from "../../testing/built-node-environment.js";

import {
  appendBounded,
  type BuiltSessionPipeCapture,
  createBoundedCapture,
  snapshotCapture,
} from "./built-session-bounded-capture.js";
import {
  assertOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRoot,
  createOwnedTurnTestBinariesDirectory,
  disposeFinishedOwnedBuiltSessionRoots,
  disposeOwnedTurnTestBinaries,
  inspectOwnedBuiltSessionTemporary,
  reapOwnedBuiltSessionRoots,
  removeOwnedBuiltSessionTemporary,
  trackOwnedBuiltSessionChild,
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
const BUILT_SESSION_OPERATION_DEADLINE_MS = 8000;
const BUILT_SESSION_FORCE_KILL_AFTER_MS = 200;
const BUILT_SESSION_STREAM_SETTLE_MS = 200;
const BUILT_SESSION_POST_KILL_WAIT_MS = 200;
export const BUILT_SESSION_CLEANUP_DEADLINE_MS = 400;
/**
 * Spawn to readiness or start failure. Off macOS the Node verifies the managed
 * Pi worker and hashes its interpreter before readiness, which alone takes
 * about half a second on an idle Linux host and more on a shared CI runner.
 */
const BUILT_SESSION_STARTUP_BOUND_MS = BUILT_SESSION_OPERATION_DEADLINE_MS;
const BUILT_SESSION_SHUTDOWN_SIGNAL_MS = 1600;
const BUILT_SESSION_SHUTDOWN_BOUND_MS =
  BUILT_SESSION_SHUTDOWN_SIGNAL_MS +
  BUILT_SESSION_FORCE_KILL_AFTER_MS +
  BUILT_SESSION_STREAM_SETTLE_MS;
const BUILT_SESSION_CLEANUP_BOUND_MS = 800;
export const BUILT_SESSION_MAX_OUTPUT_BYTES = 64 * 1024;
const PROCESS_DEADLINE_MS = BUILT_SESSION_OPERATION_DEADLINE_MS;
const PROCESS_MAX_OUTPUT_BYTES = BUILT_SESSION_MAX_OUTPUT_BYTES;
const BUILT_SESSION_CLI_BOUND_MS =
  BUILT_SESSION_OPERATION_DEADLINE_MS +
  BUILT_SESSION_FORCE_KILL_AFTER_MS +
  BUILT_SESSION_POST_KILL_WAIT_MS +
  BUILT_SESSION_STREAM_SETTLE_MS;

export type BuiltSessionTestBudgetCounts = {
  readonly cliCalls: number;
  readonly shutdowns: number;
  readonly startups: number;
};

export const builtSessionTestBudgetMs = (
  counts: BuiltSessionTestBudgetCounts,
): number =>
  counts.startups * BUILT_SESSION_STARTUP_BOUND_MS +
  counts.shutdowns * BUILT_SESSION_SHUTDOWN_BOUND_MS +
  counts.cliCalls * BUILT_SESSION_CLI_BOUND_MS +
  BUILT_SESSION_CLEANUP_BOUND_MS;

export type BuiltSessionNode = {
  readonly child: ChildProcess;
  readonly cliBinPath: string;
  readonly nodeBinPath: string;
  readonly readStderr: () => string;
  readonly root: string;
  readonly runtimeDirectory: string;
};

export type BuiltProcessOutput = {
  readonly code: null | number;
  readonly stderr: string;
  readonly stdout: string;
};

export const withSessionTestDeadline = async <TValue>(
  promise: Promise<TValue>,
  milliseconds: number,
  label: string,
): Promise<TValue> => {
  let timer: NodeJS.Timeout | undefined;
  const remaining = Math.max(0, milliseconds);
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its deadline.`));
    }, remaining);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const parseReadinessRecord = (line: string): NodeApiReadyRecord =>
  nodeApiReadyRecordSchema.parse(JSON.parse(line) as unknown);

const normalizeReadinessError = (error: unknown): Error =>
  error instanceof Error
    ? error
    : new Error("The node readiness record is invalid.");

export {
  type BuiltSessionPipeCapture,
  utf8ValidPrefixLength,
} from "./built-session-bounded-capture.js";

export const captureBuiltSessionPipe = (
  stream: NodeJS.ReadableStream | null | undefined,
): (() => BuiltSessionPipeCapture) => {
  const capture = createBoundedCapture(PROCESS_MAX_OUTPUT_BYTES);
  stream?.on("data", (chunk: Buffer) => {
    appendBounded(capture, chunk);
  });
  return () => snapshotCapture(capture);
};

export const attachBuiltSessionPipeDrain = (
  stream: NodeJS.ReadableStream | null | undefined,
): (() => string) => {
  const capture = captureBuiltSessionPipe(stream);
  return () => capture().text;
};

const hasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

const firstReadyLine = (readStdout: () => string): string | undefined => {
  const output = readStdout();
  const newline = output.indexOf("\n");
  return newline < 0 ? undefined : output.slice(0, newline);
};

type ReadinessSource = {
  readonly child: ChildProcess;
  readonly deadlineMilliseconds?: number;
  readonly readStderr: () => string;
  readonly readStdout: () => string;
};

type ReadinessWaitState = {
  readonly child: ChildProcess;
  inspect: () => void;
  onError: (error: Error) => void;
  onExit: (code: null | number) => void;
  readonly reject: (error: Error) => void;
  readonly resolve: (record: NodeApiReadyRecord) => void;
  settled: boolean;
};

const parseReadyLine = (
  readStdout: () => string,
): NodeApiReadyRecord | undefined => {
  const line = firstReadyLine(readStdout);
  return line === undefined ? undefined : parseReadinessRecord(line);
};

const finishReadiness = (
  wait: ReadinessWaitState,
  error?: Error,
  record?: NodeApiReadyRecord,
): void => {
  if (wait.settled) return;
  wait.settled = true;
  wait.child.stdout?.off("data", wait.inspect);
  wait.child.off("exit", wait.onExit);
  wait.child.off("error", wait.onError);
  if (error !== undefined) {
    wait.reject(error);
    return;
  }
  if (record === undefined) {
    wait.reject(new Error("The node readiness record is missing."));
    return;
  }
  wait.resolve(record);
};

const inspectReadiness = (
  source: ReadinessSource,
  wait: ReadinessWaitState,
): void => {
  try {
    const record = parseReadyLine(source.readStdout);
    if (record !== undefined) finishReadiness(wait, undefined, record);
  } catch (error) {
    finishReadiness(wait, normalizeReadinessError(error));
  }
};

const assignReadinessHandlers = (
  source: ReadinessSource,
  wait: ReadinessWaitState,
): void => {
  wait.inspect = (): void => {
    inspectReadiness(source, wait);
  };
  wait.onExit = (code): void => {
    finishReadiness(
      wait,
      new Error(`maia-node exited ${String(code)}: ${source.readStderr()}`),
    );
  };
  wait.onError = (error): void => {
    finishReadiness(
      wait,
      new Error(`maia-node spawn failed: ${error.message}`),
    );
  };
};

const bindReadiness = (
  source: ReadinessSource,
  wait: ReadinessWaitState,
): void => {
  assignReadinessHandlers(source, wait);
  if (hasExited(source.child)) {
    wait.onExit(source.child.exitCode);
    return;
  }
  source.child.stdout?.on("data", wait.inspect);
  source.child.once("exit", wait.onExit);
  source.child.once("error", wait.onError);
  if (hasExited(source.child)) {
    wait.onExit(source.child.exitCode);
    return;
  }
  wait.inspect();
};

const createReadinessWait = (
  source: ReadinessSource,
  resolve: (record: NodeApiReadyRecord) => void,
  reject: (error: Error) => void,
): ReadinessWaitState => ({
  child: source.child,
  inspect() {
    return;
  },
  onError() {
    return;
  },
  onExit() {
    return;
  },
  reject,
  resolve,
  settled: false,
});

const observeReadiness = (
  source: ReadinessSource,
): {
  readonly cancel: (reason: Error) => void;
  readonly promise: Promise<NodeApiReadyRecord>;
} => {
  let resolveRecord!: (record: NodeApiReadyRecord) => void;
  let rejectError!: (error: Error) => void;
  const promise = new Promise<NodeApiReadyRecord>((resolve, reject) => {
    resolveRecord = resolve;
    rejectError = reject;
  });
  const wait = createReadinessWait(source, resolveRecord, rejectError);
  bindReadiness(source, wait);
  return {
    cancel: (reason) => {
      finishReadiness(wait, reason);
    },
    promise,
  };
};

export const waitForBuiltSessionReadiness = async (
  source: ReadinessSource,
): Promise<NodeApiReadyRecord> => {
  const observed = observeReadiness(source);
  try {
    return await withSessionTestDeadline(
      observed.promise,
      source.deadlineMilliseconds ?? PROCESS_DEADLINE_MS,
      "session node readiness",
    );
  } catch (error) {
    observed.cancel(
      error instanceof Error
        ? error
        : new Error("session node readiness exceeded its deadline."),
    );
    throw error;
  }
};

type StartBuiltSessionNodeOptions = {
  readonly codexDriver?: string;
  readonly root?: string;
};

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
 * inlines each export they load from the built package. The CLI reads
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
    external: ["@maiaos/agent"],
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

const removeCreatedTemporaryQuietly = async (path: string): Promise<void> => {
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

const turnSourceCandidateTestExecutables = (): Promise<{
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

const resolveRuntimeDirectory = async (root: string): Promise<string> => {
  const entries = await readdir(root, { withFileTypes: true });
  const candidates = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, entry.name));
  const inspected = await Promise.all(
    candidates.map(async (candidate) => {
      try {
        await access(join(candidate, "auth.token"));
        return candidate;
      } catch {
        return;
      }
    }),
  );
  const matches = inspected.filter(
    (candidate): candidate is string => candidate !== undefined,
  );
  if (matches.length !== 1 || matches[0] === undefined) {
    throw new Error("Expected one isolated Maia runtime directory.");
  }
  return matches[0];
};

/**
 * The test Node's own Maia home inside its owned root, removed with the root:
 * it turns the compile cache off, and the developer's `~/.maia/config.toml`
 * never reaches the Node.
 */
const nodeHomeIn = (root: string): string => {
  const home = join(root, "maia-home");
  mkdirSync(home, { recursive: true });
  return writeUncachedNodeHome(home);
};

const makeNodeEnvironment = (
  root: string,
  options: StartBuiltSessionNodeOptions,
): NodeJS.ProcessEnv => ({
  ...process.env,
  ...builtNodeHeadroomEnvironment,
  ["MAIA_HOME"]: nodeHomeIn(root),
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
  ["MAIA_TEST_MODE"]: "1",
  ...(options.codexDriver === undefined
    ? {}
    : { ["MAIA_NODE_TEST_CODEX_DRIVER"]: options.codexDriver }),
});

const spawnTurnSourceCandidateNode = (
  root: string,
  options: StartBuiltSessionNodeOptions,
  nodeBinPath: string,
): { readonly child: ChildProcess; readonly readStderr: () => string } => {
  assertOwnedBuiltSessionRoot(root);
  const child = spawn(process.execPath, [nodeBinPath, "--desktop", "--json"], {
    env: makeNodeEnvironment(root, options),
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    trackOwnedBuiltSessionChild(root, child);
  } catch (error) {
    killIfStillRunning(child);
    throw error;
  }
  return {
    child,
    readStderr: attachBuiltSessionPipeDrain(child.stderr),
  };
};

const waitForExit = (child: ChildProcess): Promise<null | number> => {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((resolve) => {
    child.once("exit", resolve);
  });
};

const killIfStillRunning = (child: ChildProcess): void => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
  }
};

const awaitTurnSourceCandidateReadiness = async (
  child: ChildProcess,
  readStderr: () => string,
): Promise<void> => {
  try {
    await waitForBuiltSessionReadiness({
      child,
      deadlineMilliseconds: BUILT_SESSION_STARTUP_BOUND_MS,
      readStderr,
      readStdout: attachBuiltSessionPipeDrain(child.stdout),
    });
  } catch (error) {
    killIfStillRunning(child);
    try {
      await withSessionTestDeadline(
        waitForExit(child),
        BUILT_SESSION_CLEANUP_BOUND_MS,
        "node start-failure exit",
      );
    } catch {
      // Fail closed later if the child still occupies the owned root.
    }
    throw error;
  }
};

const startedTurnSourceCandidateNode = async (
  root: string,
  options: StartBuiltSessionNodeOptions,
  testExecutables: {
    readonly cliBinPath: string;
    readonly nodeBinPath: string;
  },
): Promise<BuiltSessionNode> => {
  const { child, readStderr } = spawnTurnSourceCandidateNode(
    root,
    options,
    testExecutables.nodeBinPath,
  );
  await awaitTurnSourceCandidateReadiness(child, readStderr);
  return {
    child,
    cliBinPath: testExecutables.cliBinPath,
    nodeBinPath: testExecutables.nodeBinPath,
    readStderr,
    root,
    runtimeDirectory: await resolveRuntimeDirectory(root),
  };
};

/** Starts the turn-source-candidate test Node in an owned temporary root. */
export const startBuiltSessionNode = async (
  options: StartBuiltSessionNodeOptions = {},
): Promise<BuiltSessionNode> => {
  const createdRoot =
    options.root === undefined
      ? await createOwnedBuiltSessionRoot()
      : undefined;
  const root = options.root ?? createdRoot;
  if (root === undefined) {
    throw new Error("Expected an isolated built-session root.");
  }
  try {
    return await startedTurnSourceCandidateNode(
      root,
      options,
      await turnSourceCandidateTestExecutables(),
    );
  } catch (error) {
    if (createdRoot !== undefined) {
      await removeCreatedTemporaryQuietly(createdRoot);
    }
    throw error;
  }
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

const sessionCliEnvironment = (
  node: BuiltSessionNode,
): Record<string, string | undefined> => ({
  ...process.env,
  ["MAIA_CLI_TEST_RUNTIME_ROOT"]: node.root,
  ["MAIA_NODE_COMPILE_CACHE"]: "0",
  ["MAIA_TEST_MODE"]: "1",
});

const waitForSpawnedCli = (
  child: ChildProcess,
  deadlineMilliseconds: number,
): Promise<void> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("The built CLI exceeded its deadline."));
    }, deadlineMilliseconds);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });

export const runBuiltSessionCli = async (
  node: BuiltSessionNode,
  cliArguments: readonly string[],
  input?: string,
): Promise<BuiltProcessOutput> => {
  const child = spawn(process.execPath, [node.cliBinPath, ...cliArguments], {
    env: sessionCliEnvironment(node),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const readStdout = attachBuiltSessionPipeDrain(child.stdout);
  const readStderr = attachBuiltSessionPipeDrain(child.stderr);
  child.stdin?.end(input);
  await waitForSpawnedCli(child, PROCESS_DEADLINE_MS);
  if (child.signalCode !== null) {
    throw new Error(`The built CLI exited by ${child.signalCode}.`);
  }
  return {
    code: child.exitCode,
    stderr: readStderr(),
    stdout: readStdout(),
  };
};

export const parseBuiltSessionResult = (output: string): unknown => {
  const envelope = JSON.parse(output.trim()) as unknown;
  if (!Predicate.isObject(envelope) || !Predicate.isObject(envelope.result)) {
    throw new TypeError("The built CLI result envelope is invalid.");
  }
  return envelope.result.result;
};

const requestBuiltSessionShutdown = async (
  node: BuiltSessionNode,
): Promise<void> => {
  try {
    const connection = await connectNodeApi({
      profile: "default",
      runtimeRootOverride: node.root,
    });
    await connection.client.shutdown({ messageId: "session_test_shutdown" });
  } catch {
    killIfStillRunning(node.child);
  }
};

export const shutdownBuiltSessionNode = async (
  node: BuiltSessionNode,
): Promise<null | number> => {
  await requestBuiltSessionShutdown(node);
  const code = await withSessionTestDeadline(
    waitForExit(node.child),
    BUILT_SESSION_SHUTDOWN_BOUND_MS,
    "node exit",
  );
  return code === null && node.child.signalCode !== null ? 0 : code;
};

export const describeFixedPiLegacyBoundaryBuiltSession = (
  name: string,
  suite: () => void,
): void => {
  describe(`${name} [identity-validated negative boundary]`, () => {
    afterEach(async () => {
      await reapOwnedBuiltSessionRoots();
      await disposeFinishedOwnedBuiltSessionRoots();
    });
    afterAll(async () => {
      await reapOwnedBuiltSessionRoots();
      await disposeTurnSourceCandidateTestExecutables();
      await disposeFinishedOwnedBuiltSessionRoots();
    });
    suite();
  });
};
export {
  BuiltSessionTemporaryLifecycleFailure,
  createOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRuntime,
  createOwnedTurnTestBinariesDirectory,
  disposeFinishedOwnedBuiltSessionTemporaries,
  inspectOwnedBuiltSessionTemporary,
  listBuiltSessionTemporaryOccupants,
  listOwnedBuiltSessionTemporaries,
  releaseOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
  retainOwnedBuiltSessionTemporary,
  trackOwnedBuiltSessionChild,
} from "./built-session-temporary-lifecycle.js";
