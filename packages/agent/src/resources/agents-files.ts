import { constants } from "node:fs";
import { type FileHandle, open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

/** Largest `AGENTS.md` the agent reads. */
export const MAX_AGENTS_FILE_BYTES = 1024 * 1024;

/** One `AGENTS.md` of the context: its text, and the path the agent names it by. */
export type AgentsFile = { readonly content: string; readonly path: string };

/**
 * An `AGENTS.md` the agent refuses: `outside` when a link takes it outside
 * the context root, `unreadable` for a pipe, a folder, a file over
 * `MAX_AGENTS_FILE_BYTES` or a failed read.
 */
export class AgentsFileError extends Data.TaggedError("AgentsFileError")<{
  readonly path: string;
  readonly reason: "outside" | "unreadable";
}> {}

/** Whether the target is the parent or lies under it, comparing the paths as written. */
export const isWithin = (parent: string, target: string): boolean => {
  const path = relative(parent, target);
  return (
    path === "" ||
    (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))
  );
};

/** The path with every link resolved, or none when nothing is there. */
const realPathOf = (path: string): Effect.Effect<Option.Option<string>> =>
  Effect.option(Effect.tryPromise(() => realpath(path)));

const NO_FOLLOW_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const UNBOUNDED = "no regular file within the byte limit";

/** Reads from the offset until the buffer is full or the file ends; gives the bytes held. */
const fill = (
  handle: FileHandle,
  bytes: Buffer,
  offset: number,
): Effect.Effect<number, unknown> =>
  Effect.flatMap(
    Effect.tryPromise(() =>
      handle.read(bytes, offset, bytes.byteLength - offset, offset),
    ),
    ({ bytesRead }) =>
      bytesRead === 0 || offset + bytesRead === bytes.byteLength
        ? Effect.succeed(offset + bytesRead)
        : fill(handle, bytes, offset + bytesRead),
  );

/**
 * The text of an open file. It fails on anything but a regular file of at
 * most `MAX_AGENTS_FILE_BYTES`, and on a file that grew past the size its
 * metadata gave, so the read holds at most that size and one byte.
 */
const readOpenFile = (handle: FileHandle): Effect.Effect<string, unknown> =>
  Effect.gen(function* () {
    const metadata = yield* Effect.tryPromise(() => handle.stat());
    if (!metadata.isFile() || metadata.size > MAX_AGENTS_FILE_BYTES)
      return yield* Effect.fail(UNBOUNDED);
    const bytes = Buffer.alloc(metadata.size + 1);
    const length = yield* fill(handle, bytes, 0);
    if (length > metadata.size) return yield* Effect.fail(UNBOUNDED);
    return bytes.toString("utf8", 0, length);
  });

/**
 * The text of the regular file at a resolved path. The open follows no link
 * at the path and never waits on a pipe or a device, and the checks and the
 * read use that one open file.
 */
const readRegularFile = (path: string): Effect.Effect<string, unknown> =>
  Effect.acquireUseRelease(
    Effect.tryPromise(() => open(path, NO_FOLLOW_FLAGS)),
    readOpenFile,
    (handle) => Effect.ignore(Effect.tryPromise(() => handle.close())),
  );

const readAgentsFile = (
  directory: string,
  root: string,
): Effect.Effect<readonly AgentsFile[], AgentsFileError> =>
  Effect.gen(function* () {
    const path = join(directory, "AGENTS.md");
    const target = yield* realPathOf(path);
    if (Option.isNone(target)) return [];
    if (!isWithin(root, target.value))
      return yield* Effect.fail(
        new AgentsFileError({ path, reason: "outside" }),
      );
    const content = yield* Effect.mapError(
      readRegularFile(target.value),
      () => new AgentsFileError({ path, reason: "unreadable" }),
    );
    return [{ content, path }];
  });

/**
 * The `AGENTS.md` files of the directories, in their order, leaving out a
 * directory that has none. The read resolves each file and the context root to
 * their real paths, fails on a file that a link takes outside that root, and
 * reads each one as a bounded regular file.
 */
export const readAgentsFiles = (
  directories: readonly string[],
  contextRoot: string,
): Effect.Effect<readonly AgentsFile[], AgentsFileError> =>
  Effect.gen(function* () {
    const root = yield* realPathOf(contextRoot);
    if (Option.isNone(root)) return [];
    const files = yield* Effect.forEach(directories, (directory) =>
      readAgentsFile(directory, root.value),
    );
    return files.flat();
  });
