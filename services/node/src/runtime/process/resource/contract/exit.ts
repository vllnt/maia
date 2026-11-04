import type {
  ManagedProcessExit,
  ProcessTerminationReason,
} from "./contract.js";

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

/** Reasons the Node sets to end a tree for its own sake: a stop, or a closed scope. */
const NODE_ENDED: ReadonlySet<ProcessTerminationReason> = new Set([
  "manager_scope_closed",
  "manual",
]);

/**
 * Why a tree counts as ended. The first cause the Node recorded stands (a
 * revoked authorization, a limit, a stop), except that an output saturation
 * the host reported beats a stop or a closed scope: the reader stalled first,
 * or the stop cleaned up after it. Every other host failure leaves a stop its
 * own reason, so a stop that cut a drain short settles as the stop. The
 * recorded request stays on the lifecycle and the host's failure stays on the
 * exit.
 */
export const settlementReason = (
  requested: ProcessTerminationReason | undefined,
  exit: ManagedProcessExit,
): ProcessTerminationReason => {
  if (
    exit.state === "failed" &&
    exit.hostFailure?.code === "resource_exhausted" &&
    (requested === undefined || NODE_ENDED.has(requested))
  ) {
    return "host_failure";
  }
  return (
    requested ?? (exit.state === "failed" ? "host_failure" : "leader_exited")
  );
};
