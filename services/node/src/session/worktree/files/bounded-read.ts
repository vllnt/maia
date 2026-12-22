import { type BigIntStats, constants } from "node:fs";
import { open } from "node:fs/promises";

import { Effect, Option } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";

import {
  type Accepts,
  anyRegularFile,
  CANNOT_OPEN,
  CANNOT_READ,
  pathInvalid,
  type ReadableHandle,
  withHandle,
} from "./handle.js";

/** The bytes one read of the handle puts at `offset` of `buffer`, from the same position in the file. */
const readAt = (handle: ReadableHandle, buffer: Uint8Array, offset: number) =>
  Effect.tryPromise({
    catch: () => pathInvalid(CANNOT_READ),
    try: () =>
      handle.read(buffer, {
        length: buffer.length - offset,
        offset,
        position: offset,
      }),
  });

/**
 * The handle's `size` bytes from the start, its checked size, and no other
 * count: it asks for one byte more, so a file that grew after its check
 * fails and Maia never reads past the bound, and a file cut short after its
 * check or during its read fails instead of passing as complete.
 */
const readChecked = (
  handle: ReadableHandle,
  size: number,
): Effect.Effect<Uint8Array, NodeRuntimeError> => {
  const buffer = new Uint8Array(size + 1);
  const from = (offset: number): Effect.Effect<number, NodeRuntimeError> =>
    offset === buffer.length
      ? Effect.succeed(offset)
      : readAt(handle, buffer, offset).pipe(
          Effect.flatMap(({ bytesRead }) =>
            bytesRead === 0 ? Effect.succeed(offset) : from(offset + bytesRead),
          ),
        );
  return from(0).pipe(
    Effect.filterOrFail(
      (read) => read <= size,
      () => pathInvalid("The file grew while it was read."),
    ),
    Effect.filterOrFail(
      (read) => read === size,
      () => pathInvalid("The file was cut short while it was read."),
    ),
    Effect.map(() => buffer.slice(0, size)),
  );
};

/** The handle's metadata, by its open file and never by a path. */
const statOf = (handle: ReadableHandle) =>
  Effect.tryPromise({
    catch: () => pathInvalid(CANNOT_READ),
    try: () => handle.stat({ bigint: true }),
  });

/**
 * Fails unless the handle's file holds the size, link count and change time
 * it held at its check. A file renamed over, linked or unlinked during its
 * read moves its link count and change time; a rewrite moves its change
 * time unless it falls within one tick of the file system's clock, and
 * moves its size unless it keeps the length.
 */
const unchangedSince = (handle: ReadableHandle, checked: BigIntStats) =>
  statOf(handle).pipe(
    Effect.filterOrFail(
      (now) =>
        now.size === checked.size &&
        now.nlink === checked.nlink &&
        now.ctimeNs === checked.ctimeNs,
      () => pathInvalid("The file changed while it was read."),
    ),
  );

/**
 * Reads what the handle holds, judged by the handle and never by its path
 * again: a regular file within the bound that the caller accepts, whose
 * read returns its checked size and no other count, and whose size, link
 * count and change time on the open file match its check at the end of
 * the read. A change that keeps the length within one clock tick can go
 * unseen.
 * `accepts` runs between the check and the read.
 */
export const readBoundedHandle = (
  handle: ReadableHandle,
  maximumBytes: number,
  accepts: Accepts,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  statOf(handle).pipe(
    Effect.filterOrFail(
      (metadata) => metadata.isFile() && metadata.size <= BigInt(maximumBytes),
      () =>
        pathInvalid(
          `The file is not a regular file of up to ${String(maximumBytes)} bytes.`,
        ),
    ),
    Effect.flatMap((metadata) =>
      accepts({ handle, metadata }).pipe(
        Effect.filterOrFail(
          (accepted) => accepted,
          () => pathInvalid("The file changed between its check and its read."),
        ),
        Effect.andThen(readChecked(handle, Number(metadata.size))),
        Effect.tap(() => unchangedSince(handle, metadata)),
      ),
    ),
    Effect.map(Option.some),
  );

/**
 * A read that follows no final link and never waits to open: without
 * `O_NONBLOCK` the open of a FIFO waits for a writer that may never come,
 * and holds a thread of the small pool every file call shares. With it a
 * FIFO opens at once and the handle's metadata refuses it.
 */
const READ_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

/** What a failed no-follow open means, by its error code. */
const openRefusal = (code: string | undefined): NodeRuntimeError => {
  if (code === "ENOENT") {
    return makeNodeRuntimeError("resource_not_found", "The file is missing.");
  }
  return pathInvalid(
    code === "ELOOP" ? "The file is a symbolic link." : CANNOT_OPEN,
  );
};

export const readOpened = (
  path: string,
  maximumBytes: number,
  accepts: Accepts,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  withHandle(
    () => open(path, READ_FLAGS),
    openRefusal,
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

/** Accepts a file that one name alone names, and says why it refuses one. */
export const soleRegularFile: Accepts = ({ metadata }) => {
  if (metadata.nlink === 1n) return Effect.succeed(true);
  return Effect.fail(
    pathInvalid(
      metadata.nlink === 0n
        ? "The file was removed while it was read."
        : "Another hard link names the file.",
    ),
  );
};

/**
 * Reads, as `readRegularFile` does, a regular file that no other hard link
 * names, so no name outside its folder can stand in for it.
 */
export const readSoleRegularFile = (
  path: string,
  maximumBytes: number,
): Effect.Effect<Option.Option<Uint8Array>, NodeRuntimeError> =>
  readOpened(path, maximumBytes, soleRegularFile);
