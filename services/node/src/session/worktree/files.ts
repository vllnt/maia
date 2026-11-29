import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { access, type FileHandle, lstat, open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * The no-follow file primitives a coding Session worktree needs and Effect's
 * FileSystem lacks: a symlink is never followed, read or written through.
 */
export type PathKind = "directory" | "file" | "missing" | "other" | "symlink";

const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;

const pathInvalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("path_invalid", message);

const kindOf = (metadata: Stats): PathKind => {
  if (metadata.isSymbolicLink()) return "symlink";
  if (metadata.isDirectory()) return "directory";
  return metadata.isFile() ? "file" : "other";
};

/** What a path names, without following a final symlink. */
export const pathKind = (path: string): Effect.Effect<PathKind> =>
  Effect.tryPromise({ catch: errorCode, try: () => lstat(path) }).pipe(
    Effect.map(kindOf),
    Effect.catch((error) =>
      Effect.succeed<PathKind>(error === "ENOENT" ? "missing" : "other"),
    ),
  );

const withHandle = <TValue>(
  acquire: () => Promise<FileHandle>,
  failure: (code: string | undefined) => NodeRuntimeError,
  use: (handle: FileHandle) => Effect.Effect<TValue, NodeRuntimeError>,
): Effect.Effect<TValue, NodeRuntimeError> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: (error) => failure(errorCode(error)),
      try: acquire,
    }),
    use,
    (handle) =>
      Effect.tryPromise({
        catch: errorCode,
        try: () => handle.close(),
      }).pipe(Effect.ignore),
  );

const readBoundedHandle = (
  handle: FileHandle,
  maximumBytes: number,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: () => pathInvalid("The file cannot be read safely."),
    try: () => handle.stat(),
  }).pipe(
    Effect.filterOrFail(
      (metadata) => metadata.isFile() && metadata.size <= maximumBytes,
      () =>
        pathInvalid(
          `The file is not a regular file of up to ${String(maximumBytes)} bytes.`,
        ),
    ),
    Effect.andThen(
      Effect.tryPromise({
        catch: () => pathInvalid("The file cannot be read safely."),
        try: () => handle.readFile(),
      }),
    ),
    Effect.map((bytes) => Option.some(new Uint8Array(bytes))),
  );

/**
 * Reads a regular file of at most `maximumBytes`, never through a symlink;
 * none when nothing is there.
 */
export const readRegularFile = (
  path: string,
  maximumBytes: number,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  withHandle(
    () => open(path, constants.O_RDONLY | constants.O_NOFOLLOW),
    (code) =>
      code === "ENOENT"
        ? makeNodeRuntimeError("resource_not_found", "The file is missing.")
        : pathInvalid("The file is a link or cannot be opened safely."),
    (handle) => readBoundedHandle(handle, maximumBytes),
  ).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => Effect.succeed(Option.none()),
    ),
  );

/**
 * Creates a new file with `bytes`; fails when anything, a symlink included,
 * already has its name.
 */
export const writeNewFile = (
  path: string,
  bytes: Uint8Array,
  mode: number,
): Effect.Effect<void, NodeRuntimeError> =>
  withHandle(
    () =>
      open(
        path,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          constants.O_NOFOLLOW,
        mode,
      ),
    (code) =>
      code === "EEXIST"
        ? makeNodeRuntimeError(
            "storage_conflict",
            "The worktree already has a different file at a copied path.",
          )
        : pathInvalid("The copied file cannot be created safely."),
    (handle) =>
      Effect.tryPromise({
        catch: () => pathInvalid("The copied file cannot be written."),
        try: () => handle.writeFile(bytes),
      }),
  );

/** Whether a regular file exists here and the Node may execute it. */
export const isExecutableFile = (path: string): Effect.Effect<boolean> =>
  Effect.tryPromise({
    catch: () => false,
    try: () => access(path, constants.X_OK),
  }).pipe(
    Effect.andThen(pathKind(path)),
    Effect.map((kind) => kind === "file"),
    Effect.catch(() => Effect.succeed(false)),
  );

const sha256 = (content: Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** A SHA-256 over a regular file's bytes, never through a final link; none for anything else. */
export const digestRegularFile = (
  path: string,
  maximumBytes: number,
): Effect.Effect<Option.Option<string>, NodeRuntimeError> =>
  readRegularFile(path, maximumBytes).pipe(Effect.map(Option.map(sha256)));

/** Whether `child` is `parent` or below it, by path alone. */
export const isInside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith("../");
};

/** A file read from inside a folder, named by its path below that folder. */
export type InsideFile = {
  readonly bytes: Uint8Array;
  readonly path: string;
};

/** Below `root`, real folders lead to a regular file: no link stands on the way. */
const isPlainFile = (root: string, below: string): Effect.Effect<boolean> => {
  const segments = below.split(sep);
  return Effect.forEach(segments, (_, index) =>
    pathKind(join(root, ...segments.slice(0, index + 1))),
  ).pipe(
    Effect.map((kinds) =>
      kinds.every(
        (kind, index) =>
          kind === (index === kinds.length - 1 ? "file" : "directory"),
      ),
    ),
  );
};

/**
 * Reads a regular file of at most `maximumBytes` inside `root`, named by an
 * absolute path below `root` or by a path relative to it. The read follows no
 * link below `root`, and checks for one before and after it. The answer is
 * none for a link, a file outside `root`, a missing file or one over the bound.
 */
export const readFileInside = (
  root: string,
  path: string,
  maximumBytes: number,
): Effect.Effect<Option.Option<InsideFile>> => {
  const target = resolve(root, path);
  const below = relative(root, target);
  const unread = Effect.succeed(Option.none<InsideFile>());
  if (below === "" || !isInside(root, target)) return unread;
  const plain = isPlainFile(root, below);
  const read = readRegularFile(target, maximumBytes).pipe(
    Effect.catch(() => Effect.succeed(Option.none<Uint8Array>())),
    Effect.zip(plain),
    Effect.map(([bytes, unchanged]) =>
      unchanged
        ? Option.map(bytes, (content) => ({ bytes: content, path: below }))
        : Option.none(),
    ),
  );
  return plain.pipe(Effect.flatMap((found) => (found ? read : unread)));
};
