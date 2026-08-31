import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";

/** @typedef {import("node:child_process").ChildProcessByStdio<null, import("node:stream").Readable, import("node:stream").Readable>} OwnedChild */
/** @typedef {Readonly<{ code: number | null; signal: NodeJS.Signals | null }>} OwnedExit */
/** @typedef {Readonly<{ arguments: readonly string[]; command: string; cwd?: string; environment?: NodeJS.ProcessEnv; label: string; maximumOutputBytes: number; timeoutMilliseconds?: number; visible?: boolean }>} OwnedInput */
/** @typedef {{ child: OwnedChild; cleanup: Promise<void> | undefined; closed: Promise<OwnedExit>; label: string; overflow: Promise<void>; processId: number; stderr: () => string; stdout: () => string }} OwnedHandle */
/** @typedef {{ active: Set<OwnedHandle>; controller: AbortController; interruption: string | undefined; onInterrupt: () => void; onTerminate: () => void }} SupervisorState */
/** @typedef {Readonly<{ exit: OwnedExit; kind: "closed" }> | Readonly<{ kind: "aborted" | "overflow" | "timeout" }>} OwnedOutcome */

const cleanupGraceMilliseconds = 5000;

/** @param {OwnedChild} child @returns {Promise<OwnedExit>} */
const waitForClose = (child) =>
  new Promise((resolve, reject) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve({ code: child.exitCode, signal: child.signalCode });
      return;
    }
    child.once("error", reject);
    child.once("close", (code, signal) => {
      resolve({ code, signal });
    });
  });

/** @param {{ budget: { bytes: number; maximumBytes: number }; destination?: NodeJS.WritableStream; overflow: () => void; stream: import("node:stream").Readable }} input */
const makeOutputCollector = (input) => {
  /** @type {Buffer[]} */
  const chunks = [];
  input.stream.on("data", (value) => {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    input.budget.bytes += chunk.byteLength;
    if (input.budget.bytes <= input.budget.maximumBytes) {
      chunks.push(chunk);
      if (input.destination !== undefined) input.destination.write(chunk);
      return;
    }
    input.overflow();
  });
  return () => Buffer.concat(chunks).toString("utf8");
};

/** @param {string} signal */
const interruptedError = (signal) =>
  new Error(
    `cleanup_unknown: the local artifact operation was interrupted by ${signal}; artifact evidence was withheld`,
  );

/** @returns {SupervisorState} */
const createSupervisorState = () => {
  const state = /** @type {SupervisorState} */ ({
    active: new Set(),
    controller: new globalThis.AbortController(),
    interruption: undefined,
    onInterrupt: () => {
      interruptState(state, "SIGINT");
    },
    onTerminate: () => {
      interruptState(state, "SIGTERM");
    },
  });
  process.on("SIGINT", state.onInterrupt);
  process.on("SIGTERM", state.onTerminate);
  return state;
};

/** @param {SupervisorState} state @param {string} signal */
const interruptState = (state, signal) => {
  if (state.controller.signal.aborted) return;
  state.interruption = signal;
  state.controller.abort(interruptedError(signal));
};

/** @param {SupervisorState} state */
const throwIfInterrupted = (state) => {
  if (state.interruption !== undefined) {
    throw interruptedError(state.interruption);
  }
};

/** @param {OwnedHandle} handle @param {NodeJS.Signals} signal */
const stopDirectChild = async (handle, signal) => {
  if (handle.child.exitCode !== null || handle.child.signalCode !== null) {
    return true;
  }
  handle.child.kill(signal);
  return Promise.race([
    handle.closed.then(
      () => true,
      () => true,
    ),
    delay(cleanupGraceMilliseconds).then(() => false),
  ]);
};

/** @param {SupervisorState} state @param {OwnedHandle} handle */
const terminateDirectChild = async (state, handle) => {
  const graceful = await stopDirectChild(handle, "SIGTERM");
  const stopped = graceful || (await stopDirectChild(handle, "SIGKILL"));
  if (!stopped) {
    throw new Error(
      `cleanup_unknown: ${handle.label} direct child survived cleanup`,
    );
  }
  state.active.delete(handle);
};

/** @param {SupervisorState} state @param {OwnedHandle} handle */
const terminate = (state, handle) => {
  handle.cleanup ??= terminateDirectChild(state, handle);
  return handle.cleanup;
};

/** @returns {{ overflow: Promise<void>; trigger: () => void }} */
const createOverflowSignal = () => {
  /** @type {(() => void) | undefined} */
  let trigger;
  /** @type {Promise<void>} */
  const overflow = new Promise((resolve) => {
    trigger = () => {
      resolve();
    };
  });
  return { overflow, trigger: /** @type {() => void} */ (trigger) };
};

/** @param {SupervisorState} state @param {OwnedInput} input */
const start = (state, input) => {
  throwIfInterrupted(state);
  const child = /** @type {OwnedChild} */ (
    spawn(input.command, [...input.arguments], {
      cwd: input.cwd,
      detached: false,
      env: input.environment,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    })
  );
  const closed = waitForClose(child);
  if (child.pid === undefined) {
    void closed.catch(() => false);
    throw new Error(`${input.label} did not expose an owned process ID.`);
  }
  return registerHandle({ child, closed, input, state });
};

/** @param {{ child: OwnedChild; closed: Promise<OwnedExit>; input: OwnedInput; state: SupervisorState }} parameters */
const registerHandle = ({ child, closed, input, state }) => {
  const output = createHandleOutput(input, child);
  const handle = /** @type {OwnedHandle} */ ({
    child,
    cleanup: undefined,
    closed,
    label: input.label,
    overflow: output.overflow,
    processId: /** @type {number} */ (child.pid),
    stderr: output.stderr,
    stdout: output.stdout,
  });
  state.active.add(handle);
  return handle;
};

/** @param {OwnedInput} input @param {OwnedChild} child */
const createHandleOutput = (input, child) => {
  const budget = { bytes: 0, maximumBytes: input.maximumOutputBytes };
  const signal = createOverflowSignal();
  let overflowed = false;
  const onOverflow = () => {
    if (overflowed) return;
    overflowed = true;
    signal.trigger();
  };
  const destination = input.visible === true ? process.stdout : undefined;
  const stderrDestination = input.visible === true ? process.stderr : undefined;
  return {
    overflow: signal.overflow,
    stderr: makeOutputCollector({
      budget,
      destination: stderrDestination,
      overflow: onOverflow,
      stream: child.stderr,
    }),
    stdout: makeOutputCollector({
      budget,
      destination,
      overflow: onOverflow,
      stream: child.stdout,
    }),
  };
};

/** @param {SupervisorState} state @param {OwnedHandle} handle @param {number} timeoutMilliseconds */
const makeOutcomeRace = (state, handle, timeoutMilliseconds) => {
  /** @type {NodeJS.Timeout | undefined} */
  let timeoutId;
  /** @type {(() => void) | undefined} */
  let removeAbort;
  const timeout = new Promise((resolve) => {
    timeoutId = globalThis.setTimeout(() => {
      resolve(/** @type {const} */ ({ kind: "timeout" }));
    }, timeoutMilliseconds);
  });
  const abort = abortOutcome(state, (remove) => {
    removeAbort = remove;
  });
  const outcome = Promise.race([
    handle.closed.then(
      (exit) => /** @type {const} */ ({ exit, kind: "closed" }),
    ),
    handle.overflow.then(() => /** @type {const} */ ({ kind: "overflow" })),
    timeout,
    abort,
  ]);
  const release = () => {
    globalThis.clearTimeout(timeoutId);
    removeAbort?.();
  };
  return { outcome: /** @type {Promise<OwnedOutcome>} */ (outcome), release };
};

/** @param {SupervisorState} state @param {(remove: () => void) => void} retainRemoval */
const abortOutcome = (state, retainRemoval) =>
  new Promise((resolve) => {
    if (state.controller.signal.aborted) {
      resolve(/** @type {const} */ ({ kind: "aborted" }));
      return;
    }
    const onAbort = () => {
      resolve(/** @type {const} */ ({ kind: "aborted" }));
    };
    state.controller.signal.addEventListener("abort", onAbort, { once: true });
    retainRemoval(() => {
      state.controller.signal.removeEventListener("abort", onAbort);
    });
  });

/** @param {SupervisorState} state @param {OwnedHandle} handle @param {unknown} error */
const failUnavailableChild = async (state, handle, error) => {
  try {
    await terminate(state, handle);
  } catch (cleanupError) {
    throw new Error(
      `cleanup_unknown: ${handle.label} child failure cleanup was not proven`,
      { cause: cleanupError },
    );
  }
  throw new Error(
    `cleanup_unknown: ${handle.label} child state became unavailable`,
    { cause: error },
  );
};

/** @param {SupervisorState} state @param {OwnedHandle} handle @param {number} timeoutMilliseconds */
const awaitOutcome = async (state, handle, timeoutMilliseconds) => {
  const race = makeOutcomeRace(state, handle, timeoutMilliseconds);
  try {
    return await race.outcome;
  } catch (error) {
    return await failUnavailableChild(state, handle, error);
  } finally {
    race.release();
  }
};

/** @param {SupervisorState} state @param {OwnedHandle} handle @param {Exclude<OwnedOutcome, { kind: "closed" }>} outcome */
const failIncompleteChild = async (state, handle, outcome) => {
  await terminate(state, handle);
  const detail = incompleteDetail(state, outcome);
  throw new Error(
    `cleanup_unknown: ${handle.label} ${detail}; direct child stopped but descendant cleanup is unavailable`,
  );
};

/** @param {SupervisorState} state @param {Exclude<OwnedOutcome, { kind: "closed" }>} outcome */
const incompleteDetail = (state, outcome) => {
  if (outcome.kind === "overflow") return "exceeded its output bound";
  if (outcome.kind === "timeout") return "exceeded its deadline";
  return `was interrupted by ${state.interruption ?? "an unknown signal"}`;
};

/** @param {SupervisorState} state @param {OwnedHandle} handle @param {number} timeoutMilliseconds */
const awaitResult = async (state, handle, timeoutMilliseconds) => {
  const outcome = await awaitOutcome(state, handle, timeoutMilliseconds);
  if (outcome.kind !== "closed") {
    return failIncompleteChild(state, handle, outcome);
  }
  state.active.delete(handle);
  return {
    code: outcome.exit.code,
    signal: outcome.exit.signal,
    status: outcome.exit.code,
    stderr: handle.stderr(),
    stdout: handle.stdout(),
  };
};

/** @param {SupervisorState} state */
const cleanup = async (state) => {
  const handles = [...state.active];
  const results = await Promise.all(
    handles.map((handle) => cleanupResult(terminate(state, handle))),
  );
  const failures = results.flatMap((result) =>
    result.ok ? [] : [result.error],
  );
  const remaining = [...state.active];
  if (failures.length > 0 || remaining.length > 0) {
    const firstLabel = remaining[0]?.label ?? "unknown child";
    throw new Error(
      `cleanup_unknown: ${String(remaining.length)} owned process cleanup(s) were not proven; first active child: ${firstLabel}`,
      {
        cause:
          failures.length === 0
            ? undefined
            : new AggregateError(failures, "Owned process cleanup failed."),
      },
    );
  }
};

/** @param {Promise<void>} pending */
const cleanupResult = (pending) =>
  pending.then(
    () => ({ ok: /** @type {const} */ (true) }),
    /** @param {unknown} error */
    (error) => ({ error, ok: /** @type {const} */ (false) }),
  );

/** @param {SupervisorState} state */
const close = async (state) => {
  try {
    await cleanup(state);
  } finally {
    process.off("SIGINT", state.onInterrupt);
    process.off("SIGTERM", state.onTerminate);
  }
};

export const createOwnedProcessSupervisor = () => {
  if (process.platform === "win32") {
    throw new Error(
      "cleanup_unknown: owned direct-child cleanup is unavailable on Windows",
    );
  }
  const state = createSupervisorState();
  return bindSupervisor(state);
};

/** @param {SupervisorState} state */
const bindSupervisor = (state) => {
  /** @param {OwnedHandle} handle @param {number} milliseconds */
  const awaitBoundResult = (handle, milliseconds) =>
    awaitResult(state, handle, milliseconds);
  /** @param {OwnedInput} input */
  const runBound = (input) => run(state, input);
  /** @param {OwnedInput} input */
  const startBound = (input) => start(state, input);
  /** @param {OwnedHandle} handle */
  const terminateBound = (handle) => terminate(state, handle);
  return Object.freeze({
    awaitResult: awaitBoundResult,
    cleanup: () => cleanup(state),
    close: () => close(state),
    run: runBound,
    start: startBound,
    stop: terminateBound,
    throwIfInterrupted: () => {
      throwIfInterrupted(state);
    },
  });
};

/** @param {SupervisorState} state @param {OwnedInput} input */
const run = (state, input) => {
  if (input.timeoutMilliseconds === undefined) {
    throw new TypeError(`${input.label} has no deadline.`);
  }
  return awaitResult(state, start(state, input), input.timeoutMilliseconds);
};
