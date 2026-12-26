import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../../errors/index.js";

/** The parts of a path's identity that decide who may change it. */
export type PathOwnerIdentity = {
  readonly linkCount: bigint;
  readonly mode: number;
  readonly userId: bigint;
};

/** Whether the user running the Node, or root, owns the path. */
export const ownerAllowed = (identity: PathOwnerIdentity): boolean => {
  const currentUid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  return (
    currentUid === undefined ||
    identity.userId === 0n ||
    identity.userId === BigInt(currentUid)
  );
};

/** The refusal of a managed Pi worker package path group or others may write. */
export const writablePackageMessage =
  "A path of the managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it; remove group and other write access from the package, then start the Node again.";

/** A path quoted for a POSIX shell, so a person can paste the command. */
export const shellQuoted = (path: string): string =>
  `'${path.replaceAll("'", "'\\''")}'`;

/**
 * Why the Node refuses the Node.js runtime at `path`, by its real path and with
 * the fix a person can apply; nothing when it changed while the Node read
 * it. `writable` says group or others may write it, as a world-writable tool
 * cache leaves it.
 */
export const runtimeRefusal = (
  path: string,
  identity: PathOwnerIdentity,
  writable: boolean,
): NodeRuntimeError | undefined => {
  if (writable) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} is writable by group or others. Remove that access, then start the Node again: chmod go-w ${shellQuoted(path)}. Or use a Node.js installation that only you or root can write.`,
    );
  }
  if (!ownerAllowed(identity)) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} belongs to another user, who could change it. Use a Node.js installation that you or root own.`,
    );
  }
  if (identity.linkCount !== 1n) {
    return makeNodeRuntimeError(
      "path_invalid",
      `The Node.js runtime ${path} has more than one hard link, so it can change under another name. Use a Node.js installation whose node file has one link, such as a copy of it.`,
    );
  }
  return undefined;
};

/**
 * The group-writable refusal with the one command that fixes it: a reinstall
 * does not, since the package manager reuses the same copies. The same umask
 * left the bundled Skills CLI writable, which the Skills check refuses, so
 * `folders` names its folders beside the worker package's: each package
 * folder by its real path, never a folder other software shares. The message
 * reaches the person who started the Node alone.
 * @param folders - the worker package folder, then the Skills closure's
 * @returns the refusal
 */
export const writablePackagesRefusal = (
  folders: readonly string[],
): NodeRuntimeError =>
  makeNodeRuntimeError(
    "path_invalid",
    `The managed Pi worker package is writable by group or others, as an install under a login umask of 002 leaves it, and so is the bundled Skills CLI. Remove that access, then start the Node again: chmod -R go-w ${[...new Set(folders)].map(shellQuoted).join(" ")}. A reinstall does not help: the package manager reuses the same copies.`,
  );
