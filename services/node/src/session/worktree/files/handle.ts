import type { BigIntStats, Stats } from "node:fs";
import { type FileHandle, lstat } from "node:fs/promises";

import { Effect } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

/**
 * The no-follow file primitives a coding Session worktree needs and Effect's
 * FileSystem lacks: a symlink is never followed, read or written through.
 */
export type PathKind = "directory" | "file" | "missing" | "other" | "symlink";

export const errorCode = (error: unknown): string | undefined =>
  error instanceof Error && "code" in error
    ? String((error as NodeJS.ErrnoException).code)
    : undefined;

export const pathInvalid = (message: string): NodeRuntimeError =>
  makeNodeRuntimeError("path_invalid", message);

export const CANNOT_OPEN = "The file cannot be opened safely.";
export const CANNOT_READ = "The file cannot be read safely.";

/**
 * True when a no-follow read failed because the file system would not open
 * or read the file, and false when the reader refused what it found.
 */
export const isUnreadableFile = (error: NodeRuntimeError): boolean =>
  error.message === CANNOT_OPEN || error.message === CANNOT_READ;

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

export const withHandle = <TValue>(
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
export type FileIdentity = { readonly dev: bigint; readonly ino: bigint };

export const isSameFile = (
  metadata: BigIntStats,
  expected: FileIdentity,
): boolean => metadata.dev === expected.dev && metadata.ino === expected.ino;

/** What the reader asks of an open file: its metadata and its bytes. */
export type ReadableHandle = {
  readonly read: (
    buffer: Uint8Array,
    options: {
      readonly length: number;
      readonly offset: number;
      readonly position: number;
    },
  ) => Promise<{ readonly bytesRead: number }>;
  readonly stat: (options: { readonly bigint: true }) => Promise<BigIntStats>;
};

/** An open file with the metadata its handle reports. */
type Opened = {
  readonly handle: ReadableHandle;
  readonly metadata: BigIntStats;
};

/** Whether an open file is the one its caller means to read; it may fail with its own reason. */
export type Accepts = (
  opened: Opened,
) => Effect.Effect<boolean, NodeRuntimeError>;

export const anyRegularFile: Accepts = () => Effect.succeed(true);
