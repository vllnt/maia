import type { ManagedProcessExit } from "./contract.js";

const SIGNAL_NAME = /^SIG[A-Z\d]{1,8}$/u;

/**
 * How a managed process ended, in Maia's words for a failure message: its
 * exit code, a well-formed signal name, or the process host phase that
 * failed. The host's own diagnostic stays out.
 */
export const describeProcessExit = (exit: ManagedProcessExit): string => {
  if (exit.state === "failed")
    return exit.hostFailure === undefined
      ? "its process host failed"
      : `its process host failed at ${exit.hostFailure.phase}/${exit.hostFailure.code}`;
  if (exit.code !== null) return `exit code ${String(exit.code)}`;
  return exit.signal !== null && SIGNAL_NAME.test(exit.signal)
    ? `ended by ${exit.signal}`
    : "exited";
};
