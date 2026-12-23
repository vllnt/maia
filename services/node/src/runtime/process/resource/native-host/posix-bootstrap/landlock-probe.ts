/** Kernel ABI numbers are short; a longer answer is not the helper's. */
export const LANDLOCK_PROBE_MAXIMUM_BYTES = 16;

/** A one-syscall helper needs far less; this stays well inside the SDK's 5 s request deadline. */
export const LANDLOCK_PROBE_TIMEOUT_MILLISECONDS = 2000;

/** Names why an `execFile` probe failed: a timeout, an overflow or an exit. */
export const probeFailure = (
  error: Error & { code?: unknown; killed?: boolean },
) => {
  if (error.killed === true) return "it timed out";
  if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    return "its output was too long";
  }
  return `it ended with ${String(error.code ?? error.message)}`;
};
