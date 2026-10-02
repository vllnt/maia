import process from "node:process";

/**
 * Ctrl-C reaches every process of the terminal's group. While the runner
 * waits for a synchronous child, Node cannot run a signal listener, so the
 * child's exit carries the interrupt: each wrapper turns a child that died
 * on SIGINT, or exited 130 after handling it (Vitest does), into an
 * interruption error; the stack unwinds through the cleanup (the base
 * worktree, the throwaway MAIA_HOME) and the command exits 130. The runner
 * misses a Ctrl-C that lands between two children; press it again.
 */

const interruptionCode = "MAIA_METRICS_INTERRUPTED";
const interruptedExitStatus = 130;

/** @param {unknown} error */
export const isInterruption = (error) =>
  error instanceof Error && "code" in error && error.code === interruptionCode;

/**
 * Throws when a child process ended on an interrupt.
 * @param {Readonly<{ signal?: NodeJS.Signals | null; status?: number | null }>} result
 */
export const throwIfInterrupted = (result) => {
  if (result.signal === "SIGINT" || result.status === interruptedExitStatus) {
    throw Object.assign(new Error("Interrupted."), { code: interruptionCode });
  }
};

/**
 * Keeps Node alive on SIGINT, so the interrupted child, not Node, ends the
 * run and every cleanup block runs.
 */
const keepRunning = () => {
  // The interrupted child reports the interrupt; see throwIfInterrupted.
};

/**
 * Runs `work` with Node's default exit on SIGINT replaced by `keepRunning`.
 * @template T @param {() => T} work @returns {T}
 */
export const withInterruptCleanup = (work) => {
  process.on("SIGINT", keepRunning);
  try {
    return work();
  } finally {
    process.off("SIGINT", keepRunning);
  }
};
