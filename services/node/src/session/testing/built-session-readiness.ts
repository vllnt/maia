import type { ChildProcess } from "node:child_process";

import {
  type NodeApiReadyRecord,
  nodeApiReadyRecordSchema,
} from "@maiaos/protocol";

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
export const BUILT_SESSION_STARTUP_BOUND_MS =
  BUILT_SESSION_OPERATION_DEADLINE_MS;

const BUILT_SESSION_SHUTDOWN_SIGNAL_MS = 1600;

export const BUILT_SESSION_SHUTDOWN_BOUND_MS =
  BUILT_SESSION_SHUTDOWN_SIGNAL_MS +
  BUILT_SESSION_FORCE_KILL_AFTER_MS +
  BUILT_SESSION_STREAM_SETTLE_MS;

export const BUILT_SESSION_CLEANUP_BOUND_MS = 800;

export const BUILT_SESSION_MAX_OUTPUT_BYTES = 64 * 1024;

export const PROCESS_DEADLINE_MS = BUILT_SESSION_OPERATION_DEADLINE_MS;

export const PROCESS_MAX_OUTPUT_BYTES = BUILT_SESSION_MAX_OUTPUT_BYTES;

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
