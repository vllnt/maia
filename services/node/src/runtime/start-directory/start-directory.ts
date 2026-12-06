import { isAbsolute, join, relative, sep } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import { Effect, FileSystem, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../errors/index.js";

/**
 * The folder a Session starts in: its canonical path and the device and inode
 * it had when the Node checked it, so a launch can notice a swap.
 */
export type LaunchDirectory = {
  readonly dev: number;
  readonly ino: number;
  readonly path: string;
};

/** The device and inode of `path` with its links followed, if it exists. */
export const directoryIdentity = (fs: FileSystem.FileSystem, path: string) =>
  fs.stat(path).pipe(
    Effect.map((info) =>
      info.type === "Directory" && Option.isSome(info.ino)
        ? Option.some({ dev: Number(info.dev), ino: Number(info.ino.value) })
        : Option.none(),
    ),
    Effect.orElseSucceed(() => Option.none()),
  );

/**
 * Fails closed unless the folder is still the one the Node checked. Node's
 * spawn cannot pin a directory, so this narrows the window between the check
 * and the launch; the sandbox root never follows the start directory, so a
 * swap cannot widen what the worker may write.
 */
export const requireLaunchDirectory = (directory: LaunchDirectory) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const now = yield* directoryIdentity(fs, directory.path);
    if (
      Option.isNone(now) ||
      now.value.dev !== directory.dev ||
      now.value.ino !== directory.ino
    )
      return yield* Effect.fail(
        refused("The Session start directory changed after it was checked."),
      );
  }).pipe(Effect.asVoid, Effect.provide(NodeFileSystem.layer));

/** The launch check for a Session that asked to start in a folder; none otherwise. */
export const confirmLaunchDirectory = (activation: {
  readonly startDirectory?: LaunchDirectory;
}) =>
  activation.startDirectory === undefined
    ? Effect.void
    : requireLaunchDirectory(activation.startDirectory);

const refused = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("path_invalid", message);

/** True when `path` is `root` or lies below it. */
const isInside = (root: string, path: string): boolean => {
  const from = relative(root, path);
  return (
    from === "" ||
    (from !== ".." && !from.startsWith(`..${sep}`) && !isAbsolute(from))
  );
};

/** The path with every symlink followed, when it names an existing directory. */
const realDirectory = (fs: FileSystem.FileSystem, path: string) =>
  fs.realPath(path).pipe(
    Effect.flatMap((real) =>
      directoryIdentity(fs, real).pipe(
        Effect.map((identity): Option.Option<LaunchDirectory> =>
          Option.map(identity, (value) => ({ ...value, path: real })),
        ),
      ),
    ),
    Effect.orElseSucceed(() => Option.none<LaunchDirectory>()),
  );

/**
 * Whether a folder outside the root is a checkout of the Session's own
 * repository. A Session with a Maia sandbox never passes one (SELF-FU4).
 */
export type SameRepositoryCheck = (
  path: string,
) => Effect.Effect<boolean, NodeRuntimeError>;

/**
 * Where a Session starts: the folder `requested` names, resolved against the
 * Session's root (the Workspace root, or its worktree). It must exist, be a
 * directory and, with every symlink followed, stay inside the root, or pass
 * `sameRepository` when the caller passes one. Anything else fails closed; the message
 * never repeats the path.
 */
export const resolveStartDirectory = (
  root: string,
  requested: string,
  sameRepository?: SameRepositoryCheck,
) =>
  checkStartDirectory(root, requested, sameRepository).pipe(
    Effect.provide(NodeFileSystem.layer),
  );

const checkStartDirectory = Effect.fn("Session.checkStartDirectory")(function* (
  root: string,
  requested: string,
  sameRepository?: SameRepositoryCheck,
) {
  const fs = yield* FileSystem.FileSystem;
  const realRoot = yield* realDirectory(fs, root);
  const target = Option.isNone(realRoot)
    ? realRoot
    : yield* realDirectory(
        fs,
        isAbsolute(requested)
          ? requested
          : join(realRoot.value.path, requested),
      );
  if (Option.isNone(realRoot) || Option.isNone(target))
    return yield* Effect.fail(
      refused("The Session start directory is not an existing directory."),
    );
  if (isInside(realRoot.value.path, target.value.path)) return target.value;
  if (
    sameRepository !== undefined &&
    (yield* sameRepository(target.value.path))
  )
    return target.value;
  return yield* Effect.fail(
    refused("The Session start directory is outside its root."),
  );
});
