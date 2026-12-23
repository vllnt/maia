import { join } from "node:path";

import { Effect, FileSystem } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import { pathKind } from "../files/index.js";

export const COPIED_FILE_MODE = 0o600;

export const invalidCopy = (path: string, reason: string): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    `The Project cannot copy ${path} into the worktree: ${reason}`,
  );

/** The folders on the way to a file, outermost first, as absolute paths. */
const parentFolders = (root: string, path: string): readonly string[] => {
  const segments = path.split("/").slice(0, -1);
  return segments.map((_, index) =>
    join(root, ...segments.slice(0, index + 1)),
  );
};

/** Every folder on the way is a real folder, never a symlink. */
export const requireRealFolders = (
  root: string,
  path: string,
): Effect.Effect<void, NodeRuntimeError> =>
  Effect.forEach(
    parentFolders(root, path),
    (folder) =>
      pathKind(folder).pipe(
        Effect.filterOrFail(
          (kind) => kind === "directory",
          () => invalidCopy(path, "a folder on its path is missing or a link."),
        ),
      ),
    { discard: true },
  );

const makeRealFolder = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  folder: string,
): Effect.Effect<void, NodeRuntimeError> =>
  pathKind(folder).pipe(
    Effect.flatMap((kind) => {
      if (kind === "directory") return Effect.void;
      return kind === "missing"
        ? fileSystem
            .makeDirectory(folder, { mode: 0o755 })
            .pipe(
              Effect.mapError(() =>
                invalidCopy(path, "a folder cannot be created."),
              ),
            )
        : Effect.fail(
            invalidCopy(
              path,
              "a folder on its worktree path is a link or file.",
            ),
          );
    }),
  );

/** Creates the missing folders inside the worktree; an existing link fails. */
export const makeRealFolders = (
  root: string,
  path: string,
): Effect.Effect<void, NodeRuntimeError, FileSystem.FileSystem> =>
  FileSystem.FileSystem.pipe(
    Effect.flatMap((fileSystem) =>
      Effect.forEach(
        parentFolders(root, path),
        (folder) => makeRealFolder(fileSystem, path, folder),
        { discard: true },
      ),
    ),
  );

export const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
  left.byteLength === right.byteLength &&
  left.every((byte, index) => byte === right[index]);
