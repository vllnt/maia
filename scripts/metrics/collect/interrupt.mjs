import process from "node:process";

/**
 * Ctrl-C reaches every process of the terminal's group. While the runner
 * waits for a synchronous child, Node cannot run a signal listener, so the
 * child's exit carries the interrupt: each wrapper turns a child that ended on
 * SIGINT into an interruption error, the stack unwinds through the
 * cleanup (the base worktree, the throwaway MAIA_HOME), and the command exits
 * 130.
 */

const interruptionCode = "MAIA_METRICS_INTERRUPTED";

/** @param {unknown} error */
export const isInterruption = (error) =>
  error instanceof Error && "code" in error && error.code === interruptionCode;

/**
 * Throws when a child process ended on an interrupt.
 * @param {Readonly<{ signal?: NodeJS.Signals | null }>} result
 */
export const throwIfInterrupted = (result) => {
  if (result.signal === "SIGINT") {
    throw Object.assign(new Error(`Interrupted (${result.signal}).`), {
      code: interruptionCode,
    });
  }
};

/**
 * Records an interrupt that arrived between children; Node runs it once the
 * synchronous work returns, and the command then exits 130.
 */
const markInterrupted = () => {
  process.exitCode = 130;
};

/**
 * Runs `work` with Node's default exit on SIGINT replaced by a listener, so
 * the interrupted child, not Node, ends the run and every cleanup block runs.
 * @template T @param {() => T} work @returns {T}
 */
export const withInterruptCleanup = (work) => {
  process.on("SIGINT", markInterrupted);
  try {
    return work();
  } finally {
    process.off("SIGINT", markInterrupted);
  }
};
