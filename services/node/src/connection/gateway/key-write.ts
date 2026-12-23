import { open } from "node:fs/promises";
import { join } from "node:path";

import {
  Clock,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  type Redacted,
  Schedule,
} from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  closeHandle,
  createFlags,
  GATEWAY_KEY_FILE_NAME,
  type KeyFileName,
  type KeyLocation,
  promised,
  readKeyFile,
  requirePrivateRoot,
  storeFailure,
  writeKey,
} from "./key-read.js";

const TEMPORARY_SUFFIX = ".tmp";
const temporaryPrefix = (name: KeyFileName): string => `${name}.`;
const isTemporary = (name: KeyFileName, entry: string): boolean =>
  entry.startsWith(temporaryPrefix(name)) && entry.endsWith(TEMPORARY_SUFFIX);

export const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
  error.reason._tag === "AlreadyExists";

/** A store finishes in well under this; an older temporary file is a crash's. */
const STALE_TEMPORARY_MILLISECONDS = 60_000;

const isStale = (
  fileSystem: FileSystem.FileSystem,
  path: string,
  now: number,
) =>
  fileSystem.stat(path).pipe(
    Effect.map((info) =>
      Option.match(info.mtime, {
        onNone: () => false,
        onSome: (modified) =>
          now - modified.getTime() > STALE_TEMPORARY_MILLISECONDS,
      }),
    ),
    Effect.orElseSucceed(() => false),
  );

/**
 * Removes temporary files a crashed store left behind, so a key linked
 * before the crash has one hard link again and reads. A recent temporary
 * file belongs to a store still running and stays.
 */
const removeStaleTemporaries = (
  fileSystem: FileSystem.FileSystem,
  root: string,
  name: KeyFileName,
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const names = yield* fileSystem.readDirectory(root);
    yield* Effect.forEach(
      names
        .filter((entry) => isTemporary(name, entry))
        .map((entry) => join(root, entry)),
      (path) =>
        isStale(fileSystem, path, now).pipe(
          Effect.flatMap((stale) =>
            stale ? fileSystem.remove(path) : Effect.void,
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.mapError(storeFailure(name)));

/**
 * A concurrent store holds a second link to the key until it removes its
 * temporary file, so a read retries briefly before it fails closed.
 */
const readSettledKey = (location: KeyLocation) =>
  readKeyFile(location).pipe(
    Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 8 }),
  );

const writeTemporary = (
  name: KeyFileName,
  path: string,
  key: Redacted.Redacted,
) =>
  Effect.acquireUseRelease(
    promised(name, () => open(path, createFlags, 0o600)),
    (handle) => writeKey(name, handle, key),
    (handle) => closeHandle(name, handle),
  );

/**
 * Makes the new entries in a directory durable, opening it without following
 * a link; Windows has no directory handle.
 */
export const syncDirectory = (
  fileSystem: FileSystem.FileSystem,
  directory: string,
  name: KeyFileName,
) =>
  process.platform === "win32"
    ? Effect.void
    : Effect.scoped(
        fileSystem
          .open(directory, { flag: "r", noFollow: true })
          .pipe(Effect.flatMap((handle) => handle.sync)),
      ).pipe(Effect.mapError(storeFailure(name)));

/**
 * Writes the key to a fresh temporary file, syncs it, then links it onto its
 * name. The link fails if a key exists, so the first key stays and a reader
 * never sees a partial file. Returns what it did.
 */
const linkNewKey = Effect.fn("KeyFile.link")(function* (
  root: string,
  name: KeyFileName,
  key: Redacted.Redacted,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const crypto = yield* SecureRandom.SecureRandom;
  const suffix = yield* crypto
    .uuidV4()
    .pipe(Effect.mapError(storeFailure(name)));
  const temporary = join(
    root,
    `${temporaryPrefix(name)}${suffix}${TEMPORARY_SUFFIX}`,
  );
  const linked = yield* writeTemporary(name, temporary, key).pipe(
    Effect.andThen(
      fileSystem.link(temporary, join(root, name)).pipe(
        Effect.as(true),
        Effect.catchIf(isAlreadyExists, () => Effect.succeed(false)),
        Effect.mapError(storeFailure(name)),
      ),
    ),
    Effect.ensuring(fileSystem.remove(temporary).pipe(Effect.ignore)),
  );
  yield* syncDirectory(fileSystem, root, name);
  return linked;
});

/**
 * Stores the key unless the Connection already holds a valid one, so a
 * retried creation never replaces the first key. Returns what it did.
 */
export const storeKeyFile = Effect.fn("KeyFile.store")(function* (
  location: KeyLocation,
  key: Redacted.Redacted,
) {
  const { name, root } = location;
  yield* requirePrivateRoot(root, storeFailure(name));
  const fileSystem = yield* FileSystem.FileSystem;
  yield* removeStaleTemporaries(fileSystem, root, name);
  const stored = yield* linkNewKey(root, name, key);
  yield* readSettledKey(location);
  return stored ? ("stored" as const) : ("kept" as const);
});

export const storeGatewayKey = (root: string, key: Redacted.Redacted) =>
  storeKeyFile({ name: GATEWAY_KEY_FILE_NAME, root }, key);
