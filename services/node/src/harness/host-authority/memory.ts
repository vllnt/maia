import { processResourcePolicy } from "../../runtime/process/resource/contract/index.js";

/** The memory a sandboxed executor Session's process tree may hold. */
const SANDBOXED_SESSION_MEMORY_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * The memory cap of one executor Session's process tree, decided by its
 * authority alone (SELF-FU12); every executor launch takes its cap from here.
 * A host-authority Session already runs as the Node's user on the host, so
 * its tree gets the host policy's cap, the most the process manager admits.
 * A sandboxed Session, and any tree with no host authority, keeps 4 GiB.
 */
export const executorSessionMemoryBytes = (activation: {
  readonly hostAuthority?: unknown;
}): number =>
  activation.hostAuthority === undefined
    ? SANDBOXED_SESSION_MEMORY_BYTES
    : processResourcePolicy.maximumMemoryBytes;
