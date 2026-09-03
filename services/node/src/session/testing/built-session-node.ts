import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  access,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  type LocalNodeReadyRecord,
  localNodeReadyRecordSchema,
} from "@maiaos/protocol";
import { connectLocalNode } from "@maiaos/sdk/node";
import { Effect } from "effect";
import * as Predicate from "effect/Predicate";
import { build } from "esbuild";
import { afterAll, afterEach, describe, it } from "vitest";

import {
  embeddedManagedPiWorkerDefines,
  inspectManagedPiWorkerArtifact,
  releaseIdentityOf,
} from "../../runtime/process/resource/managed-pi-artifact.js";
import {
  embeddedNativeProcessHostDefines,
  type NativeProcessHostReleaseIdentity,
  validateNativeProcessHostReleaseIdentity,
} from "../../runtime/process/resource/native-host-release-identity.js";

import {
  appendBounded,
  type BuiltSessionPipeCapture,
  createBoundedCapture,
  snapshotCapture,
} from "./built-session-bounded-capture.js";
import {
  runSupervisedCli,
  SupervisedCliFailure,
} from "./built-session-cli-supervisor.js";
import { BuiltSessionAuthorityFailure } from "./built-session-execution-failure.js";
import {
  BUILT_SESSION_STRONG_PROVIDER_NAME,
  inspectBuiltSessionStrongProvider,
} from "./built-session-execution-policy.js";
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
const AGENT_HARNESS_PACKAGE_PATH = fileURLToPath(
  new URL("../../../../../packages/agent-harness/", import.meta.url),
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
export const BUILT_SESSION_CLI_BIN_PATH = builtArtifactPath(
  "MAIA_BUILT_SESSION_CLI_BIN_PATH",
  fileURLToPath(
    new URL("../../../../../apps/cli/dist/bin/maia.mjs", import.meta.url),
  ),
);
export const BUILT_SESSION_OPERATION_DEADLINE_MS = 8000;
export const BUILT_SESSION_FORCE_KILL_AFTER_MS = 200;
export const BUILT_SESSION_STREAM_SETTLE_MS = 200;
export const BUILT_SESSION_POST_KILL_WAIT_MS = 200;
export const BUILT_SESSION_CLEANUP_DEADLINE_MS = 400;
export const BUILT_SESSION_STARTUP_BOUND_MS = 2000;
export const BUILT_SESSION_SHUTDOWN_SIGNAL_MS = 1600;
export const BUILT_SESSION_SHUTDOWN_BOUND_MS =
  BUILT_SESSION_SHUTDOWN_SIGNAL_MS +
  BUILT_SESSION_FORCE_KILL_AFTER_MS +
  BUILT_SESSION_STREAM_SETTLE_MS;
export const BUILT_SESSION_CLEANUP_BOUND_MS = 800;
export const BUILT_SESSION_MAX_OUTPUT_BYTES = 64 * 1024;
export const BUILT_SESSION_PROCESS_DEADLINE_MS =
  BUILT_SESSION_OPERATION_DEADLINE_MS;
export const BUILT_SESSION_GIT_COMMAND_BOUND_MS = 8000;
export const BUILT_SESSION_BARRIER_WAIT_BOUND_MS = 8000;
export const BUILT_SESSION_SDK_CALL_BOUND_MS =
  BUILT_SESSION_OPERATION_DEADLINE_MS;
export const BUILT_SESSION_GIT_REPOSITORY_COMMANDS = 5;
export const BUILT_SESSION_IDLE_SESSION_CLI_CALLS = 2;
const PROCESS_DEADLINE_MS = BUILT_SESSION_OPERATION_DEADLINE_MS;
const PROCESS_MAX_OUTPUT_BYTES = BUILT_SESSION_MAX_OUTPUT_BYTES;
export const BUILT_SESSION_CLI_BOUND_MS =
  BUILT_SESSION_OPERATION_DEADLINE_MS +
  BUILT_SESSION_FORCE_KILL_AFTER_MS +
  BUILT_SESSION_POST_KILL_WAIT_MS +
  BUILT_SESSION_STREAM_SETTLE_MS;

export type BuiltSessionTestBudgetCounts = {
  readonly barrierWaits?: number;
  readonly cliCalls: number;
  readonly crashWaits?: number;
  readonly extraMilliseconds?: number;
  readonly gitCommands?: number;
  readonly idleSessions?: number;
  readonly sdkCalls?: number;
  readonly shutdowns: number;
  readonly startups: number;
};

export const builtSessionTestBudgetMs = (
  counts: BuiltSessionTestBudgetCounts,
): number => {
  const idleSessions = counts.idleSessions ?? 0;
  return (
    counts.startups * BUILT_SESSION_STARTUP_BOUND_MS +
    counts.shutdowns * BUILT_SESSION_SHUTDOWN_BOUND_MS +
    (counts.cliCalls + idleSessions * BUILT_SESSION_IDLE_SESSION_CLI_CALLS) *
      BUILT_SESSION_CLI_BOUND_MS +
    ((counts.gitCommands ?? 0) +
      idleSessions * BUILT_SESSION_GIT_REPOSITORY_COMMANDS) *
      BUILT_SESSION_GIT_COMMAND_BOUND_MS +
    (counts.barrierWaits ?? 0) * BUILT_SESSION_BARRIER_WAIT_BOUND_MS +
    (counts.sdkCalls ?? 0) * BUILT_SESSION_SDK_CALL_BOUND_MS +
    (counts.crashWaits ?? 0) * BUILT_SESSION_STREAM_SETTLE_MS +
    (counts.extraMilliseconds ?? 0) +
    BUILT_SESSION_CLEANUP_BOUND_MS
  );
};

export type BuiltSessionNode = {
  readonly child: ChildProcess;
  readonly cliBinPath: string;
  readonly nodeBinPath: string;
  readonly readStderr: () => string;
  readonly root: string;
  readonly runtimeDirectory: string;
  readonly sessionAuthorityId: string;
  readonly turnSourceCandidateStarted?: boolean;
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

export const mapSequentially = async <TItem, TResult>(
  items: readonly TItem[],
  mapper: (item: TItem) => Promise<TResult>,
): Promise<readonly TResult[]> => {
  if (items.length === 0) return [];
  const [head, ...tail] = items;
  if (head === undefined) return [];
  return [await mapper(head), ...(await mapSequentially(tail, mapper))];
};

const parseReadinessRecord = (line: string): LocalNodeReadyRecord =>
  localNodeReadyRecordSchema.parse(JSON.parse(line) as unknown);

const normalizeReadinessError = (error: unknown): Error =>
  error instanceof Error
    ? error
    : new Error("The node readiness record is invalid.");

export type { BuiltSessionPipeCapture } from "./built-session-bounded-capture.js";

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

const SENSITIVE_DIAGNOSTIC_KEY =
  /^(authorization|bearer|credential|password|secret|token)$/iu;

const DIAGNOSTIC_BEARER_PATTERN = /Bearer\s+\S+/giu;
const DIAGNOSTIC_FIELD_PATTERN =
  /["']?(?:authorization|bearer|credential|password|secret|token)["']?\s*[:=][ \t]*["']?(?:\\.|[^\\"'}\s,])+["']?/giu;
const DIAGNOSTIC_MULTILINE_PATTERN =
  /["']?(?:authorization|bearer|credential|password|secret|token)["']?\s*[:=][ \t]*\n[ \t]*\S+/giu;
const DIAGNOSTIC_MARKER_PATTERN = /MAIA_TEST_SECRET_[A-Za-z0-9+/=_-]+/gu;

const redactDiagnosticText = (text: string): string =>
  text
    .replaceAll(DIAGNOSTIC_BEARER_PATTERN, "[redacted]")
    .replaceAll(DIAGNOSTIC_FIELD_PATTERN, "[redacted]")
    .replaceAll(DIAGNOSTIC_MULTILINE_PATTERN, "[redacted]")
    .replaceAll(DIAGNOSTIC_MARKER_PATTERN, "[redacted]");

const redactDiagnosticValue = (value: unknown, key?: string): unknown => {
  if (key !== undefined && SENSITIVE_DIAGNOSTIC_KEY.test(key)) {
    return "[redacted]";
  }
  if (typeof value === "string") return redactDiagnosticText(value);
  if (Array.isArray(value)) {
    return value.map((entry) => redactDiagnosticValue(entry));
  }
  if (!Predicate.isObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([entryKey, entryValue]) => [
      entryKey,
      redactDiagnosticValue(entryValue, entryKey),
    ]),
  );
};

export const redactBuiltSessionDiagnostic = (text: string): string => {
  const trimmed = text.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.stringify(redactDiagnosticValue(JSON.parse(trimmed)));
    } catch {
      // Fall through to the text fallback for mixed diagnostic blobs.
    }
  }
  return redactDiagnosticText(text);
};

const redactDiagnosticCause = (
  cause: unknown,
  seen = new Set<unknown>(),
): string => {
  if (cause === undefined || cause === null || seen.has(cause)) return "";
  seen.add(cause);
  if (typeof cause === "string") return redactBuiltSessionDiagnostic(cause);
  if (cause instanceof Error) {
    const nested = redactDiagnosticCause(cause.cause, seen);
    return nested === ""
      ? redactBuiltSessionDiagnostic(cause.message)
      : `${redactBuiltSessionDiagnostic(cause.message)}\ncause:\n${nested}`;
  }
  if (Predicate.isObject(cause)) {
    try {
      return JSON.stringify(redactDiagnosticValue(cause));
    } catch {
      return redactBuiltSessionDiagnostic(String(cause));
    }
  }
  return redactBuiltSessionDiagnostic(String(cause));
};

const describeUnixSocket = (path: string): string => {
  if (!existsSync(path)) return "missing";
  const probe = spawnSync(
    process.execPath,
    [
      "-e",
      "const n=require('node:net');const s=n.createConnection(process.argv[1]);const t=setTimeout(()=>{s.destroy();process.exit(2)},200);s.once('connect',()=>{clearTimeout(t);s.end();process.exit(0)});s.once('error',()=>{clearTimeout(t);process.exit(1)});",
      path,
    ],
    { encoding: "utf8", timeout: 400 },
  );
  if (probe.status === 0) return "accepts";
  if (probe.status === 1) return "refused";
  return "stale";
};

export const describeBuiltSessionNode = (node: BuiltSessionNode): string => {
  const exit = node.child.exitCode;
  const signal = node.child.signalCode;
  const stderr = redactBuiltSessionDiagnostic(node.readStderr());
  const sockets = `sockets node=${describeUnixSocket(join(node.runtimeDirectory, "node.sock"))} control=${describeUnixSocket(join(node.runtimeDirectory, "control.sock"))}`;
  if (signal !== null) {
    return `maia-node exited by ${signal}\n${sockets}\n${stderr}`;
  }
  if (exit === null) {
    return `maia-node still running\n${sockets}\n${stderr}`;
  }
  return `maia-node exited ${String(exit)}\n${sockets}\n${stderr}`;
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
  readonly resolve: (record: LocalNodeReadyRecord) => void;
  settled: boolean;
};

const parseReadyLine = (
  readStdout: () => string,
): LocalNodeReadyRecord | undefined => {
  const line = firstReadyLine(readStdout);
  return line === undefined ? undefined : parseReadinessRecord(line);
};

const finishReadiness = (
  wait: ReadinessWaitState,
  error?: Error,
  record?: LocalNodeReadyRecord,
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
  resolve: (record: LocalNodeReadyRecord) => void,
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
  readonly promise: Promise<LocalNodeReadyRecord>;
} => {
  let resolveRecord!: (record: LocalNodeReadyRecord) => void;
  let rejectError!: (error: Error) => void;
  const promise = new Promise<LocalNodeReadyRecord>((resolve, reject) => {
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
): Promise<LocalNodeReadyRecord> => {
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
  readonly activationBarrier?: boolean;
  readonly codexCleanupBarrier?: boolean;
  readonly codexDisabledMcpServers?: readonly string[];
  readonly codexDriver?: string;
  readonly codexExecutable?: string;
  readonly codexExecutableSha256?: string;
  readonly codexExecutableVersion?: string;
  readonly codexWorkspaceWrite?: boolean;
  readonly dropMutationResponse?: boolean;
  readonly integrationAuthorization?: boolean;
  readonly reconcileAdmissionBarrier?: boolean;
  readonly reconciliationBarrier?: boolean;
  readonly root?: string;
  readonly startupDelayMilliseconds?: number;
  readonly turnBarrier?: boolean;
  readonly turnSourceCandidateTestEntries?: boolean;
};

export type StartParkedBuiltSessionNodeOptions = {
  readonly activationBarrier?: boolean;
  readonly codexDriver?: string;
  readonly root: string;
  readonly runtimeDirectory: string;
  readonly turnBarrier?: boolean;
  readonly turnSourceCandidateTestEntries: true;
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

const TURN_SOURCE_CANDIDATE_STARTED_SESSION_AUTHORITY_ID =
  "session_turn_source_candidate";

let testExecutableBuild:
  | Promise<{
      readonly cliBinPath: string;
      readonly nodeBinPath: string;
      readonly root: string;
    }>
  | undefined;

const buildTestExecutable = async (
  entryPoint: string,
  outfile: string,
  define?: Readonly<Record<string, string>>,
): Promise<void> => {
  await build({
    alias: {
      ["@maiaos/agent-harness/managed-worker/protocol"]: fileURLToPath(
        new URL(
          "../../../../../packages/agent-harness/dist/managed-worker/protocol.js",
          import.meta.url,
        ),
      ),
    },
    bundle: true,
    ...(define === undefined ? {} : { define }),
    entryPoints: [entryPoint],
    external: ["@maiaos/agent-harness"],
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

const nativeProcessHostIdentity = async (): Promise<
  NativeProcessHostReleaseIdentity | undefined
> => {
  if (process.platform !== "darwin" || process.arch !== "arm64") return;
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
  const identity = validateNativeProcessHostReleaseIdentity({
    basename: basename(parsed.artifact.path),
    protocolVersion: parsed.protocolVersion,
    sha256: parsed.artifact.sha256,
    targetTriple: parsed.targetTriple,
  });
  if (identity === undefined)
    throw new TypeError("The built native process-host identity is missing.");
  return identity;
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
  const packageRoot = join(
    binariesRoot,
    "node_modules",
    "@maiaos",
    "agent-harness",
  );
  await mkdir(packageRoot, { mode: 0o700, recursive: true });
  await Promise.all([
    copyFile(
      join(AGENT_HARNESS_PACKAGE_PATH, "package.json"),
      join(packageRoot, "package.json"),
    ),
    copyFile(
      join(AGENT_HARNESS_PACKAGE_PATH, "README.md"),
      join(packageRoot, "README.md"),
    ),
    cp(join(AGENT_HARNESS_PACKAGE_PATH, "dist"), join(packageRoot, "dist"), {
      recursive: true,
    }),
  ]);
};

const managedPiWorkerTestIdentity = () =>
  releaseIdentityOf(
    inspectManagedPiWorkerArtifact({
      entryPath: join(
        AGENT_HARNESS_PACKAGE_PATH,
        "dist/managed-worker/main.js",
      ),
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
  const identity = await nativeProcessHostIdentity();
  const managedPiIdentity = managedPiWorkerTestIdentity();
  await Promise.all([
    buildTurnSourceCandidateTestCli(cliBinPath),
    copyManagedPiWorkerTestPackage(root),
    buildTestExecutable(TEST_NODE_ENTRY_PATH, nodeBinPath, {
      ...embeddedManagedPiWorkerDefines(managedPiIdentity),
      ...embeddedNativeProcessHostDefines(identity),
    }),
    ...(identity === undefined
      ? []
      : [
          copyFile(
            join(dirname(BUILT_SESSION_NODE_BIN_PATH), identity.basename),
            join(root, identity.basename),
          ),
        ]),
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

const rejectUnqualifiedBuiltSessionStart = (): Promise<BuiltSessionNode> => {
  const status = inspectBuiltSessionStrongProvider();
  return Promise.reject(
    new BuiltSessionAuthorityFailure({
      helpersCreated: 0,
      message: status.message,
      reason: "platform_unsupported",
      targetsCreated: 0,
    }),
  );
};

const disabledMcpEnvironment = (
  names: readonly string[] | undefined,
): NodeJS.ProcessEnv =>
  names === undefined
    ? {}
    : { ["MAIA_NODE_TEST_CODEX_DISABLED_MCP_SERVERS"]: names.join(",") };

const codexExecutableEnvironment = (
  executable: string | undefined,
): NodeJS.ProcessEnv =>
  executable === undefined
    ? {}
    : {
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE"]: executable,
        ["PATH"]: `${dirname(executable)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      };

const makeCodexTestEnvironment = (
  options: StartBuiltSessionNodeOptions,
): NodeJS.ProcessEnv => ({
  ...(options.codexDriver === undefined
    ? {}
    : { ["MAIA_NODE_TEST_CODEX_DRIVER"]: options.codexDriver }),
  ...codexExecutableEnvironment(options.codexExecutable),
  ...(options.codexExecutableSha256 === undefined
    ? {}
    : {
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE_SHA256"]:
          options.codexExecutableSha256,
      }),
  ...(options.codexExecutableVersion === undefined
    ? {}
    : {
        ["MAIA_NODE_TEST_CODEX_EXECUTABLE_VERSION"]:
          options.codexExecutableVersion,
      }),
  ...(options.codexCleanupBarrier
    ? { ["MAIA_NODE_TEST_CODEX_CLEANUP_BARRIER"]: "1" }
    : {}),
  ...(options.codexWorkspaceWrite
    ? { ["MAIA_NODE_TEST_CODEX_WORKSPACE_WRITE"]: "1" }
    : {}),
  ...disabledMcpEnvironment(options.codexDisabledMcpServers),
});

const makeSessionTestEnvironment = (
  options: StartBuiltSessionNodeOptions,
): NodeJS.ProcessEnv => ({
  ...(options.activationBarrier
    ? { ["MAIA_NODE_TEST_SESSION_ACTIVATION_BARRIER"]: "1" }
    : {}),
  ...(options.dropMutationResponse
    ? { ["MAIA_NODE_TEST_DROP_MUTATION_RESPONSE"]: "1" }
    : {}),
  ...(options.integrationAuthorization
    ? { ["MAIA_NODE_TEST_INTEGRATION_AUTHORIZATION"]: "1" }
    : {}),
  ...(options.reconcileAdmissionBarrier
    ? { ["MAIA_NODE_TEST_RECONCILE_BARRIER"]: "1" }
    : {}),
  ...(options.reconciliationBarrier
    ? { ["MAIA_NODE_TEST_SESSION_RECONCILIATION_BARRIER"]: "1" }
    : {}),
  ...(options.turnBarrier
    ? { ["MAIA_NODE_TEST_SESSION_TURN_BARRIER"]: "1" }
    : {}),
});

const makeNodeEnvironment = (
  root: string,
  options: StartBuiltSessionNodeOptions,
): NodeJS.ProcessEnv => ({
  ...process.env,
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
  ["MAIA_NODE_TEST_MODE"]: "1",
  ["MAIA_NODE_TEST_RUNTIME_ROOT"]: root,
  ...makeCodexTestEnvironment(options),
  ...makeSessionTestEnvironment(options),
});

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

const rejectUnavailableBuiltSessionLifecycle = (
  action: "crash" | "exit",
): Promise<null | number> =>
  Promise.reject(
    new Error(
      `node ${action} cleanup remained unknown because strong built-session execution is unavailable.`,
    ),
  );

const isTurnSourceCandidateStarted = (node: BuiltSessionNode): boolean =>
  node.turnSourceCandidateStarted === true;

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
    sessionAuthorityId: TURN_SOURCE_CANDIDATE_STARTED_SESSION_AUTHORITY_ID,
    turnSourceCandidateStarted: true,
  };
};

const startTurnSourceCandidateBuiltSession = async (
  options: StartBuiltSessionNodeOptions,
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

export const startBuiltSessionNode = (
  options: StartBuiltSessionNodeOptions = {},
): Promise<BuiltSessionNode> =>
  options.turnSourceCandidateTestEntries === true
    ? startTurnSourceCandidateBuiltSession(options)
    : rejectUnqualifiedBuiltSessionStart();

const parkedTurnSourceCandidateNode = async (
  options: StartParkedBuiltSessionNodeOptions,
): Promise<BuiltSessionNode> => {
  const testExecutables = await turnSourceCandidateTestExecutables();
  const { child, readStderr } = spawnTurnSourceCandidateNode(
    options.root,
    {
      ...options,
      reconcileAdmissionBarrier: true,
    },
    testExecutables.nodeBinPath,
  );
  return {
    child,
    cliBinPath: testExecutables.cliBinPath,
    nodeBinPath: testExecutables.nodeBinPath,
    readStderr,
    root: options.root,
    runtimeDirectory: options.runtimeDirectory,
    sessionAuthorityId: TURN_SOURCE_CANDIDATE_STARTED_SESSION_AUTHORITY_ID,
    turnSourceCandidateStarted: true,
  };
};

export const startParkedBuiltSessionNode = (
  options: StartParkedBuiltSessionNodeOptions,
): Promise<BuiltSessionNode> => parkedTurnSourceCandidateNode(options);

export const crashBuiltSessionNode = (
  node: BuiltSessionNode,
): Promise<null | number> => {
  if (!isTurnSourceCandidateStarted(node)) {
    return rejectUnavailableBuiltSessionLifecycle("crash");
  }
  node.child.kill("SIGKILL");
  return withSessionTestDeadline(
    waitForExit(node.child),
    BUILT_SESSION_CLEANUP_BOUND_MS,
    "node crash",
  );
};

const sessionCliEnvironment = (
  node: BuiltSessionNode,
): Record<string, string | undefined> => ({
  ...process.env,
  ["MAIA_CLI_TEST_MODE"]: "1",
  ["MAIA_CLI_TEST_RUNTIME_ROOT"]: node.root,
});

type SessionCliRunOptions = {
  readonly deadlineMilliseconds?: number;
  readonly input?: string;
  readonly programPath?: string;
  readonly signal?: AbortSignal;
};

const supervisedCliErrorMessage = (
  node: BuiltSessionNode,
  cause: SupervisedCliFailure,
): string => {
  const cleanup = redactDiagnosticCause(cause.cleanupCause);
  const nested = redactDiagnosticCause(cause.cause);
  const suffix = [
    cleanup === "" ? "" : `\ncleanup cause:\n${cleanup}`,
    nested === "" ? "" : `\ncause:\n${nested}`,
  ].join("");
  return redactBuiltSessionDiagnostic(
    `${cause.reason}: ${cause.message}\ncli stdout:\n${cause.stdout}\ncli stderr:\n${cause.stderr}${suffix}\n${describeBuiltSessionNode(node)}`,
  );
};

const toCliError = (node: BuiltSessionNode, cause: unknown): Error => {
  if (cause instanceof SupervisedCliFailure) {
    return new Error(supervisedCliErrorMessage(node, cause));
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  if (/interrupt/i.test(message)) {
    return new Error(
      redactBuiltSessionDiagnostic(
        `cancelled: The built CLI was cancelled.\n${describeBuiltSessionNode(node)}`,
      ),
    );
  }
  if (cause instanceof Error) {
    const nested = redactDiagnosticCause(cause.cause);
    return new Error(
      redactBuiltSessionDiagnostic(
        nested === "" ? cause.message : `${cause.message}\ncause:\n${nested}`,
      ),
    );
  }
  return new Error("The built CLI failed.");
};

const sessionCliRequest = (
  node: BuiltSessionNode,
  cliArguments: readonly string[],
  options: SessionCliRunOptions,
) => ({
  abortSignal: options.signal,
  cliArguments:
    options.programPath === undefined
      ? [node.cliBinPath, ...cliArguments]
      : cliArguments,
  deadlineMilliseconds: options.deadlineMilliseconds ?? PROCESS_DEADLINE_MS,
  environment: sessionCliEnvironment(node),
  forceKillAfterMilliseconds: BUILT_SESSION_FORCE_KILL_AFTER_MS,
  maxOutputBytes: PROCESS_MAX_OUTPUT_BYTES,
  postKillWaitMilliseconds: BUILT_SESSION_POST_KILL_WAIT_MS,
  program: options.programPath ?? process.execPath,
  rootPath: node.root,
  sessionAuthorityId: node.sessionAuthorityId,
  stdin: options.input,
  streamSettleMilliseconds: BUILT_SESSION_STREAM_SETTLE_MS,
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

const runDirectTurnSourceCandidateCli = async (
  node: BuiltSessionNode,
  cliArguments: readonly string[],
  options: SessionCliRunOptions = {},
): Promise<BuiltProcessOutput> => {
  const program = options.programPath ?? process.execPath;
  const argv =
    options.programPath === undefined
      ? [node.cliBinPath, ...cliArguments]
      : [...cliArguments];
  const child = spawn(program, argv, {
    env: sessionCliEnvironment(node),
    stdio: ["pipe", "pipe", "pipe"],
  });
  const readStdout = attachBuiltSessionPipeDrain(child.stdout);
  const readStderr = attachBuiltSessionPipeDrain(child.stderr);
  child.stdin?.end(options.input);
  await waitForSpawnedCli(
    child,
    options.deadlineMilliseconds ?? PROCESS_DEADLINE_MS,
  );
  if (child.signalCode !== null) {
    throw new Error(`The built CLI exited by ${child.signalCode}.`);
  }
  return {
    code: child.exitCode,
    stderr: readStderr(),
    stdout: readStdout(),
  };
};

const runSessionCliPromise = (
  node: BuiltSessionNode,
  cliArguments: readonly string[],
  options: SessionCliRunOptions = {},
): Promise<BuiltProcessOutput> => {
  if (isTurnSourceCandidateStarted(node)) {
    return runDirectTurnSourceCandidateCli(node, cliArguments, options);
  }
  return Effect.runPromise(
    runSupervisedCli(sessionCliRequest(node, cliArguments, options)),
  ).then(
    (output) => output,
    (error: unknown) => {
      throw toCliError(node, error);
    },
  );
};

export const runBuiltSessionCliWithDeadline = (
  node: BuiltSessionNode,
  arguments_: readonly string[],
  options: {
    readonly deadlineMilliseconds: number;
    readonly input?: string;
    readonly programPath?: string;
    readonly signal?: AbortSignal;
  },
): Promise<BuiltProcessOutput> =>
  runSessionCliPromise(node, arguments_, options);

export const runBuiltSessionCliAsync = (
  node: BuiltSessionNode,
  arguments_: readonly string[],
  input?: string,
): Promise<BuiltProcessOutput> =>
  runSessionCliPromise(node, arguments_, { input });

export const runBuiltSessionCli = (
  node: BuiltSessionNode,
  arguments_: readonly string[],
  input?: string,
): Promise<BuiltProcessOutput> =>
  runBuiltSessionCliAsync(node, arguments_, input);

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
    const connection = await connectLocalNode({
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
  if (!isTurnSourceCandidateStarted(node)) {
    return rejectUnavailableBuiltSessionLifecycle("exit");
  }
  await requestBuiltSessionShutdown(node);
  const code = await withSessionTestDeadline(
    waitForExit(node.child),
    BUILT_SESSION_SHUTDOWN_BOUND_MS,
    "node exit",
  );
  return code === null && node.child.signalCode !== null ? 0 : code;
};

export const assertUnqualifiedBuiltSessionStart = async (): Promise<void> => {
  try {
    await startBuiltSessionNode();
  } catch (error) {
    if (!(error instanceof BuiltSessionAuthorityFailure)) throw error;
    if (error.reason !== "platform_unsupported") throw error;
    if (error.helpersCreated !== 0 || error.targetsCreated !== 0) {
      throw new Error("An unqualified start created a helper or target.");
    }
    return;
  }
  throw new Error("Expected platform_unsupported before target creation.");
};

export const describeStrongBuiltSession = (
  name: string,
  suite: () => void,
): void => {
  const status = inspectBuiltSessionStrongProvider();
  describe(`${name} [unqualified ${status.platform}]`, () => {
    it(`returns platform_unsupported before helper or target (${BUILT_SESSION_STRONG_PROVIDER_NAME} unavailable)`, async () => {
      await assertUnqualifiedBuiltSessionStart();
    });
  });
  describe.skipIf(!status.available)(
    `${name} [requires ${BUILT_SESSION_STRONG_PROVIDER_NAME}]`,
    suite,
  );
};

// Identity-validated test-entry suites. Does not consult
// linux-delegated-cgroup-v2 or unskip ordinary-binary suites.
export const describeTurnSourceCandidateBuiltSession = (
  name: string,
  suite: () => void,
): void => {
  describe(`${name} [identity-validated turn-source-candidate test entries]`, () => {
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
  decodeBoundedUtf8,
  utf8ValidPrefixLength,
} from "./built-session-bounded-capture.js";
export {
  assertOwnedBuiltSessionRoot,
  BuiltSessionTemporaryLifecycleFailure,
  createOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRuntime,
  createOwnedTurnTestBinariesDirectory,
  disposeFinishedOwnedBuiltSessionRoots,
  disposeFinishedOwnedBuiltSessionTemporaries,
  inspectOwnedBuiltSessionTemporary,
  isBuiltSessionTemporaryName,
  listBuiltSessionTemporaryOccupants,
  listOwnedBuiltSessionTemporaries,
  reapOwnedBuiltSessionRoot,
  reapOwnedBuiltSessionRoots,
  releaseOwnedBuiltSessionTemporary,
  removeOwnedBuiltSessionTemporary,
  retainOwnedBuiltSessionTemporary,
  trackOwnedBuiltSessionChild,
} from "./built-session-temporary-lifecycle.js";
