import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * A path with its links resolved, spelled as the operating system stores
 * it. On macOS that is each folder's own letter case and Unicode form:
 * `fs.realpath` and Effect's `FileSystem.realPath` keep the spelling the
 * caller gave, and Codex and the file systems compare the stored one.
 * Undefined when the path does not exist.
 */
export const nativeRealpath = (path: string): string | undefined => {
  try {
    return realpathSync.native(path);
  } catch {
    return undefined;
  }
};

/**
 * Where a path lies, as the operating system spells it: its nearest
 * existing folder resolved, then the part not created yet.
 */
export const nativeLocation = (path: string): string => {
  const real = nativeRealpath(path);
  if (real !== undefined) return real;
  const parent = dirname(path);
  return parent === path ? path : join(nativeLocation(parent), basename(path));
};

/** True when `path` is `root` or lies in it. */
const inside = (root: string, path: string): boolean => {
  const from = relative(root, path);
  return (
    from === "" ||
    (from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from))
  );
};

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

/** What a worker launch must keep apart: the Node's private folders and the folders the worker gets. */
export type WorkerFolders = {
  /** The Node's other private paths a worker never reads, such as its runtime folder. */
  readonly denials: readonly string[];
  /** The worktree and the start folder the worker opens in. */
  readonly folders: readonly string[];
  /** The Node's state folder. */
  readonly stateRoot: string;
};

/**
 * Refuses a worker launch whose state folder is not an absolute path, or
 * whose worktree or start folder is one of the Node's private folders or
 * lies in one: the worker's grants on its own folders would reopen the
 * denial. Both sides compare where they lie, as the operating system
 * spells them.
 */
export const requireWorkerOutsideDenials = (
  input: WorkerFolders,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.suspend(() => {
    if (!isAbsolute(input.stateRoot))
      return Effect.fail(
        refused("The Node's state folder is not an absolute path."),
      );
    const denials = [input.stateRoot, ...input.denials].map(nativeLocation);
    return input.folders
      .map(nativeLocation)
      .some((folder) => denials.some((denial) => inside(denial, folder)))
      ? Effect.fail(
          refused(
            "A worker's worktree or start folder cannot be one of the Node's private folders or lie in one.",
          ),
        )
      : Effect.void;
  });
