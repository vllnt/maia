import { Effect, Predicate } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

import {
  dataVolumeSpelling,
  locatePath,
  locationPath,
  locationWithin,
  type PathLocation,
} from "./path-location.js";
import {
  absolutePathSpelling,
  directoryIdentity,
  type FileIdentity,
  resolverOf,
  type ResolverPlatform,
  sameFile,
} from "./resolver-host.js";

/** Whether a tool's path reaches a denial: `clear`, `denied`, or `unresolved` when the Node cannot locate either side. */
export type DenialReach = "clear" | "denied" | "unresolved";

/**
 * Whether a path, or where a caller located it, lies in one of `denials`
 * or holds one (a search from it would reach it), each denial in every
 * spelling that names it. It locates every denial again at each call, so
 * one created after the launch counts as soon as it exists.
 */
export const reachesDenial = (
  path: PathLocation | string,
  denials: readonly string[],
  options: ResolverPlatform = {},
): DenialReach => {
  if (denials.length === 0) return "clear";
  const target = typeof path === "string" ? locatePath(path, options) : path;
  if (target === undefined) return "unresolved";
  const located = denials.map((denial) => locatePath(denial, options));
  if (!located.every(Predicate.isNotUndefined)) return "unresolved";
  const resolver = resolverOf(options);
  return located
    .flatMap((denial) => {
      const long = dataVolumeSpelling(denial, resolver);
      return long === undefined ? [denial] : [denial, long];
    })
    .some(
      (denial) =>
        locationWithin(denial, target, options) ||
        locationWithin(target, denial, options),
    )
    ? "denied"
    : "clear";
};

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("configuration_invalid", message);

const unresolved = () =>
  refused(
    "The Node cannot tell where one of its private folders lies: a link or a folder on its path cannot be resolved.",
  );

/** Where a path lies, as one path; fails closed when the resolver cannot tell (see `locatePath`). */
export const resolvedLocation = (
  path: string,
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.suspend(() => {
    const location = locatePath(path);
    return location === undefined
      ? Effect.fail(unresolved())
      : Effect.succeed(locationPath(location));
  });

/** Each path as named and where it lies, without repeats; fails closed when the Node cannot locate one. */
export const denialSpellings = (
  paths: readonly string[],
): Effect.Effect<readonly string[], NodeRuntimeError> =>
  Effect.forEach(paths, (path) =>
    resolvedLocation(path).pipe(Effect.map((real) => [path, real])),
  ).pipe(Effect.map((pairs) => [...new Set(pairs.flat())]));

/**
 * The shared temporary folder where it lies: `/tmp` may itself be a link
 * or a bind mount. Fails closed when it does not resolve to an existing
 * folder.
 */
export const temporaryRootLocation = (
  options: ResolverPlatform = {},
): Effect.Effect<string, NodeRuntimeError> =>
  Effect.suspend(() => {
    const location = locatePath("/tmp", options);
    return location === undefined || location.tail.length > 0
      ? Effect.fail(unresolved())
      : Effect.succeed(location.existing);
  });

/** What a worker launch must keep apart: the Node's private folders and the folders the worker gets. */
export type WorkerFolders = {
  /** The Node's other private paths a worker never reads, such as its runtime folder. */
  readonly denials: readonly string[];
  /** The worktree and the start folder the worker opens in. */
  readonly folders: readonly string[];
  /** The Node's state folder. */
  readonly stateRoot: string;
};

/** A worker folder where it lies, with the identity it had when the Node checked it. */
export type CheckedFolder = {
  readonly identity: FileIdentity;
  readonly path: string;
};

const NOT_A_FOLDER =
  "A worker's worktree or start folder must be an existing folder the Node can resolve.";

const checkedFolder = (path: string): CheckedFolder | undefined => {
  const location = locatePath(path);
  if (location === undefined || location.tail.length > 0) return undefined;
  const identity = directoryIdentity(location.existing);
  return identity === undefined
    ? undefined
    : { identity, path: location.existing };
};

const checkFolders = (
  input: WorkerFolders,
): NodeRuntimeError | readonly CheckedFolder[] => {
  if (absolutePathSpelling(input.stateRoot) === undefined)
    return refused("The Node's state folder is not an absolute path.");
  const folders = input.folders.map(checkedFolder);
  if (!folders.every(Predicate.isNotUndefined)) return refused(NOT_A_FOLDER);
  const denials = [input.stateRoot, ...input.denials].map((denial) =>
    locatePath(denial),
  );
  if (!denials.every(Predicate.isNotUndefined)) return unresolved();
  const located = folders.map((folder) => locatePath(folder.path));
  if (!located.every(Predicate.isNotUndefined)) return refused(NOT_A_FOLDER);
  return located.some((folder) =>
    denials.some((denial) => locationWithin(denial, folder)),
  )
    ? refused(
        "A worker's worktree or start folder cannot be one of the Node's private folders or lie in one.",
      )
    : folders;
};

/**
 * Refuses a worker launch whose state folder is not an absolute path,
 * whose worktree or start folder is not an existing folder the Node can
 * resolve, whose private folders it cannot locate, or whose worktree or
 * start folder is one of the Node's private folders or lies in one: the
 * worker's grants on its own folders would reopen the denial. Succeeds
 * with each folder where it lies, in the order given.
 */
export const requireWorkerOutsideDenials = (
  input: WorkerFolders,
): Effect.Effect<readonly CheckedFolder[], NodeRuntimeError> =>
  Effect.suspend(() => {
    const checked = checkFolders(input);
    return "code" in checked ? Effect.fail(checked) : Effect.succeed(checked);
  });

/**
 * The same check again right before a spawn, after the Node made its
 * per-Session folders: it also refuses when a folder now lies elsewhere
 * or is another folder than the one checked before.
 */
export const requireFoldersUnchanged = (
  input: WorkerFolders,
  before: readonly CheckedFolder[],
): Effect.Effect<void, NodeRuntimeError> =>
  requireWorkerOutsideDenials(input).pipe(
    Effect.flatMap((now) =>
      now.length === before.length &&
      now.every(
        (folder, index) =>
          folder.path === before[index]?.path &&
          sameFile(folder.identity, before[index]?.identity),
      )
        ? Effect.void
        : Effect.fail(
            refused(
              "A worker's worktree or start folder changed after the Node checked it.",
            ),
          ),
    ),
  );
