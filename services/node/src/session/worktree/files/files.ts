import { createHash } from "node:crypto";
import { type BigIntStats, constants, type Stats } from "node:fs";
import { access, type FileHandle, lstat, open } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

import { Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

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

const unreadable = (code: string | undefined) =>
  pathInvalid(
    `A worktree path cannot be read (${code ?? "unknown error"}), so its size is unknown.`,
  );

/**
 * A path's own bytes, never following a link: a file's or a link's size. A
 * folder counts none, because Git lists each file in it apart. A missing
 * path holds none, and any other error fails.
 */
export const entrySize = (
  path: string,
): Effect.Effect<number, NodeRuntimeError> =>
  Effect.tryPromise({ catch: errorCode, try: () => lstat(path) }).pipe(
    Effect.matchEffect({
      onFailure: (code) =>
        code === "ENOENT" ? Effect.succeed(0) : Effect.fail(unreadable(code)),
      onSuccess: (metadata) =>
        Effect.succeed(metadata.isDirectory() ? 0 : metadata.size),
    }),
  );

const lstatOf = (path: string) =>
  Effect.tryPromise({ catch: errorCode, try: () => lstat(path) });

/**
 * Whether two paths name one entry on disk, as two spellings do on a
 * case-insensitive disk, or two hard links. Links are never followed; any
 * error answers no.
 */
export const sameEntry = (
  left: string,
  right: string,
): Effect.Effect<boolean> =>
  Effect.all([lstatOf(left), lstatOf(right)]).pipe(
    Effect.map(([one, two]) => one.dev === two.dev && one.ino === two.ino),
    Effect.orElseSucceed(() => false),
  );

/** A regular file's permission bits, never following a link; none for any other entry or on an error. */
export const filePermissions = (
  path: string,
): Effect.Effect<Option.Option<number>> =>
  lstatOf(path).pipe(
    Effect.map((metadata) =>
      metadata.isFile()
        ? Option.some(metadata.mode & 0o777)
        : Option.none<number>(),
    ),
    Effect.orElseSucceed(() => Option.none<number>()),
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

/** What names one file on its filesystem, whatever path leads to it. */
type FileIdentity = { readonly dev: bigint; readonly ino: bigint };

const isSameFile = (metadata: BigIntStats, expected: FileIdentity): boolean =>
  metadata.dev === expected.dev && metadata.ino === expected.ino;

/** An open file with the metadata its handle reports. */
type Opened = { readonly handle: FileHandle; readonly metadata: BigIntStats };

/** Whether an open file is the one its caller means to read. */
type Accepts = (opened: Opened) => Effect.Effect<boolean>;

const anyRegularFile: Accepts = () => Effect.succeed(true);

/**
 * Reads what the handle holds, judged by the handle and never by its path
 * again: a regular file within the bound that the caller accepts.
 */
const readBoundedHandle = (
  handle: FileHandle,
  maximumBytes: number,
  accepts: Accepts,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  Effect.tryPromise({
    catch: () => pathInvalid("The file cannot be read safely."),
    try: () => handle.stat({ bigint: true }),
  }).pipe(
    Effect.filterOrFail(
      (metadata) => metadata.isFile() && metadata.size <= BigInt(maximumBytes),
      () =>
        pathInvalid(
          `The file is not a regular file of up to ${String(maximumBytes)} bytes.`,
        ),
    ),
    Effect.flatMap((metadata) => accepts({ handle, metadata })),
    Effect.filterOrFail(
      (accepted) => accepted,
      () => pathInvalid("The file changed between its check and its read."),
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
 * A read that follows no final link and never waits to open: without
 * `O_NONBLOCK` the open of a FIFO waits for a writer that may never come,
 * and holds a thread of the small pool every file call shares. With it a
 * FIFO opens at once and the handle's metadata refuses it.
 */
const READ_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const readOpened = (
  path: string,
  maximumBytes: number,
  accepts: Accepts,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  withHandle(
    () => open(path, READ_FLAGS),
    (code) =>
      code === "ENOENT"
        ? makeNodeRuntimeError("resource_not_found", "The file is missing.")
        : pathInvalid("The file is a link or cannot be opened safely."),
    (handle) => readBoundedHandle(handle, maximumBytes, accepts),
  ).pipe(
    Effect.catchIf(
      (error) => error.code === "resource_not_found",
      () => Effect.succeed(Option.none()),
    ),
  );

/**
 * Reads a regular file of at most `maximumBytes`, never through a symlink
 * and never waiting on a FIFO; none when nothing is there.
 */
export const readRegularFile = (
  path: string,
  maximumBytes: number,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  readOpened(path, maximumBytes, anyRegularFile);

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

/** Where a caller expects a file: at `below`, under `root`. */
type Place = { readonly below: string; readonly root: string };

/** The bytes of the regular file at a place; none when nothing is there. */
type PlaceReader = (
  place: Place,
  maximumBytes: number,
) => Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError>;

/**
 * The longest path below a folder that a read follows, in names. Reading
 * through open folders holds one descriptor per name, so the bound caps what
 * one read can hold.
 */
export const INSIDE_FILE_MAXIMUM_DEPTH = 32;

const FOLDER_FLAGS =
  constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

const notAFolder = (): NodeRuntimeError =>
  pathInvalid("A folder on the way to the file is a link or cannot be opened.");

/**
 * The name of `child` inside an open folder. The kernel resolves it from the
 * folder the descriptor holds, whatever the folder's own path names by now.
 */
const childOf = (folder: FileHandle, child: string): string =>
  `/proc/self/fd/${String(folder.fd)}/${child}`;

/** Opens each name from the folder that holds it, and reads the last one. */
const readThrough = (
  folder: FileHandle,
  names: readonly string[],
  maximumBytes: number,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> => {
  const [name, ...rest] = names;
  if (name === undefined) return Effect.succeed(Option.none());
  return rest.length === 0
    ? readOpened(childOf(folder, name), maximumBytes, anyRegularFile)
    : withHandle(
        () => open(childOf(folder, name), FOLDER_FLAGS),
        notAFolder,
        (next) => readThrough(next, rest, maximumBytes),
      );
};

/**
 * Reads through open folders: `root` opens once, then each name opens from
 * the folder before it and follows no link. No path below `root` resolves a
 * second time, so a name that changes during the read cannot lead elsewhere.
 * A host without `/proc/self/fd` answers none.
 */
const readThroughFolders: PlaceReader = ({ below, root }, maximumBytes) =>
  withHandle(
    () => open(root, constants.O_RDONLY | constants.O_DIRECTORY),
    notAFolder,
    (folder) => readThrough(folder, below.split(sep), maximumBytes),
  );

/** What a path names without following a final link; none when nothing answers. */
const linkMetadata = (
  path: string,
): Effect.Effect<Option.Option<BigIntStats>> =>
  Effect.option(
    Effect.tryPromise({
      catch: errorCode,
      try: () => lstat(path, { bigint: true }),
    }),
  );

/**
 * The regular file at a place that real folders lead to, with no link on the
 * way; none for anything else.
 */
const plainFileAt = ({
  below,
  root,
}: Place): Effect.Effect<Option.Option<FileIdentity>> => {
  const names = below.split(sep);
  return Effect.forEach(names, (_, index) =>
    linkMetadata(join(root, ...names.slice(0, index + 1))),
  ).pipe(
    Effect.map((found) =>
      found.slice(0, -1).every(Option.exists((folder) => folder.isDirectory()))
        ? Option.filter(found.at(-1) ?? Option.none(), (file) => file.isFile())
        : Option.none(),
    ),
  );
};

/** Whether the open file is `expected`, and still stands at its place. */
const standsAt =
  (place: Place, expected: FileIdentity): Accepts =>
  ({ metadata }) =>
    isSameFile(metadata, expected)
      ? plainFileAt(place).pipe(
          Effect.map(Option.exists((file) => isSameFile(metadata, file))),
        )
      : Effect.succeed(false);

/**
 * Reads by a walk before the open and a walk after it: the file the handle
 * holds must have the device and inode both walks found at the place. Each
 * walk resolves the path afresh, so a folder swapped for a link and back at
 * the instants of both walks would still pass; `readThroughFolders` has no
 * such instant.
 */
const readWalked: PlaceReader = (place, maximumBytes) =>
  plainFileAt(place).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none()),
        onSome: (file) =>
          readOpened(
            join(place.root, place.below),
            maximumBytes,
            standsAt(place, file),
          ),
      }),
    ),
  );

/** How a host reads a file inside a folder. */
export type InsideReadStrategy = "open-folders" | "two-walks";

const READERS: Readonly<Record<InsideReadStrategy, PlaceReader>> = {
  ["open-folders"]: readThroughFolders,
  ["two-walks"]: readWalked,
};

/**
 * A reader of regular files of at most `maximumBytes` inside `root`, named
 * by an absolute path below `root` or by a path relative to it. Real folders
 * must lead to the file, with no link below `root`. A path that changes
 * during the read, to a link, another file, a FIFO or a device, answers none
 * and never waits. The answer is also none for a file outside `root`, a
 * missing file, one over the bound and one more than
 * `INSIDE_FILE_MAXIMUM_DEPTH` names below `root`.
 */
export const makeInsideFileReader =
  (strategy: InsideReadStrategy) =>
  (
    root: string,
    path: string,
    maximumBytes: number,
  ): Effect.Effect<Option.Option<InsideFile>> => {
    const target = resolve(root, path);
    const below = relative(root, target);
    const unread = Effect.succeed(Option.none<InsideFile>());
    const tooDeep = below.split(sep).length > INSIDE_FILE_MAXIMUM_DEPTH;
    if (below === "" || tooDeep || !isInside(root, target)) return unread;
    return READERS[strategy]({ below, root }, maximumBytes).pipe(
      Effect.map(Option.map((bytes) => ({ bytes, path: below }))),
      Effect.catch(() => unread),
    );
  };

/**
 * Reads a file inside a folder (`makeInsideFileReader`). Linux reads through
 * open folders; a host without `/proc/self/fd` walks the path before and
 * after the open.
 */
export const readFileInside = makeInsideFileReader(
  process.platform === "linux" ? "open-folders" : "two-walks",
);
