import { type ChildProcess, spawn } from "node:child_process";
import { access, readdir } from "node:fs/promises";
import { join } from "node:path";

import { connectNodeApi } from "@maiaos/sdk/node";
import * as Predicate from "effect/Predicate";
import { afterAll, afterEach, describe } from "vitest";

import { builtNodeHomeEnvironment } from "../../testing/built-node-environment.js";

import {
  appendBounded,
  type BuiltSessionPipeCapture,
  createBoundedCapture,
  snapshotCapture,
} from "./built-session-bounded-capture.js";
import {
  disposeTurnSourceCandidateTestExecutables,
  removeCreatedTemporaryQuietly,
  turnSourceCandidateTestExecutables,
} from "./built-session-executables.js";
import {
  BUILT_SESSION_CLEANUP_BOUND_MS,
  BUILT_SESSION_SHUTDOWN_BOUND_MS,
  BUILT_SESSION_STARTUP_BOUND_MS,
  PROCESS_DEADLINE_MS,
  PROCESS_MAX_OUTPUT_BYTES,
  waitForBuiltSessionReadiness,
  withSessionTestDeadline,
} from "./built-session-readiness.js";
import {
  assertOwnedBuiltSessionRoot,
  createOwnedBuiltSessionRoot,
  disposeFinishedOwnedBuiltSessionRoots,
  reapOwnedBuiltSessionRoots,
  trackOwnedBuiltSessionChild,
} from "./built-session-temporary-lifecycle.js";
export {
  buildTurnSourceCandidateTestCli,
  BUILT_SESSION_NODE_BIN_PATH,
  disposeTurnSourceCandidateTestExecutables,
} from "./built-session-executables.js";
export {
  BUILT_SESSION_CLEANUP_DEADLINE_MS,
  BUILT_SESSION_MAX_OUTPUT_BYTES,
  type BuiltSessionTestBudgetCounts,
  builtSessionTestBudgetMs,
  waitForBuiltSessionReadiness,
  withSessionTestDeadline,
} from "./built-session-readiness.js";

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

type StartBuiltSessionNodeOptions = {
  readonly codexDriver?: string;
  readonly root?: string;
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
 * The test Node's environment. Its own Maia home sits inside its owned root,
 * removed with the root, so the developer's `~/.maia/config.toml` never
 * reaches the Node.
 */
const makeNodeEnvironment = (
  root: string,
  options: StartBuiltSessionNodeOptions,
): NodeJS.ProcessEnv => ({
  ...process.env,
  ...builtNodeHomeEnvironment(join(root, "maia-home"), root),
  ["MAIA_NODE_TEST_COOPERATIVE_PROCESS_FIXTURE"]: "1",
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

const sessionCliEnvironment = (
  node: BuiltSessionNode,
): Record<string, string | undefined> => ({
  ...process.env,
  ["MAIA_HOME"]: join(node.root, "maia-home"),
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
