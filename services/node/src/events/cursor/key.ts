import { randomBytes } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { dirname } from "node:path";

import { Effect, FileSystem, Option, Ref, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  NodeRuntimeError,
} from "../../runtime/errors/index.js";

const KEY_BYTES = 32;
const PRIVATE_MODE_MASK = 0o077;
const READ_FLAGS =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const CREATE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_EXCL |
  constants.O_NOFOLLOW;

const unsafe = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "The Maia event cursor key is unavailable or unsafe.",
  );

const privateKeyFile = (metadata: BigIntStats): boolean =>
  metadata.isFile() &&
  metadata.nlink === 1n &&
  metadata.size === BigInt(KEY_BYTES) &&
  (typeof process.getuid !== "function" ||
    metadata.uid === BigInt(process.getuid())) &&
  (process.platform === "win32" ||
    (Number(metadata.mode) & PRIVATE_MODE_MASK) === 0);

const errorHasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const readKey = (handle: FileHandle) =>
  Effect.gen(function* () {
    const metadata = yield* Effect.tryPromise({
      catch: unsafe,
      try: () => handle.stat({ bigint: true }),
    });
    if (!privateKeyFile(metadata)) return yield* Effect.fail(unsafe());
    const bytes = Buffer.alloc(KEY_BYTES + 1);
    const { bytesRead } = yield* Effect.tryPromise({
      catch: unsafe,
      try: () => handle.read(bytes, 0, bytes.byteLength, 0),
    });
    if (bytesRead !== KEY_BYTES) return yield* Effect.fail(unsafe());
    return bytes.subarray(0, KEY_BYTES);
  });

const openFile = (path: string, flags: number) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => open(path, flags, 0o600),
  });

const closeFile = (handle: FileHandle) =>
  Effect.tryPromise({ catch: unsafe, try: () => handle.close() }).pipe(
    Effect.ignore,
  );

const readExisting = (path: string) =>
  Effect.acquireUseRelease(openFile(path, READ_FLAGS), readKey, closeFile);

const writeNew = (handle: FileHandle) =>
  Effect.gen(function* () {
    const key = randomBytes(KEY_BYTES);
    // A restrictive umask can leave the new file unreadable: set the mode.
    if (process.platform !== "win32")
      yield* Effect.tryPromise({
        catch: unsafe,
        try: () => handle.chmod(0o600),
      });
    yield* Effect.tryPromise({
      catch: unsafe,
      try: () => handle.writeFile(key),
    });
    yield* Effect.tryPromise({ catch: unsafe, try: () => handle.sync() });
    return key;
  });

const syncDirectory = (directory: string) =>
  process.platform === "win32"
    ? Effect.void
    : Effect.acquireUseRelease(
        openFile(directory, READ_FLAGS),
        (handle) =>
          Effect.tryPromise({ catch: unsafe, try: () => handle.sync() }),
        closeFile,
      ).pipe(Effect.ignore);

const publishKey = (temporary: string, path: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.rename(temporary, path).pipe(Effect.mapError(unsafe));
  });

const removeTemporary = (temporary: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.remove(temporary, { force: true });
  }).pipe(Effect.ignore);

/**
 * Writes the key to a private temp file in the same directory, flushes it and
 * renames it to `path`. The final name never shows a partial key, and a crash
 * leaves at most a stray temp file. The rename replaces a file that appeared
 * meanwhile, so a single creator must run: the Node's instance lock allows one
 * Node per profile, and the loader below runs one load at a time.
 */
const createNew = (path: string) => {
  const temporary = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  return Effect.acquireUseRelease(
    openFile(temporary, CREATE_FLAGS),
    writeNew,
    closeFile,
  ).pipe(
    Effect.tap(() => publishKey(temporary, path)),
    Effect.onError(() => removeTemporary(temporary)),
    Effect.tap(() => syncDirectory(dirname(path))),
  );
};

/**
 * Loads the Node's cursor signing key from `path` and creates it when the file
 * is absent. A present file that is unreadable, malformed, shared or owned by
 * another user fails closed: the key is never regenerated over it, because a
 * new key would invalidate every issued cursor.
 */
export const loadCursorKey = (path: string) =>
  readExisting(path).pipe(
    Effect.catch((error) =>
      errorHasCode(error, "ENOENT") ? createNew(path) : Effect.fail(error),
    ),
    Effect.mapError((error) =>
      error instanceof NodeRuntimeError ? error : unsafe(),
    ),
  );

/**
 * A loader that reads the key once and keeps it. Loads run one at a time, and
 * a failure is not kept: the next call checks the file again.
 */
export const makeCursorKeyLoader = (path: string) =>
  Effect.gen(function* () {
    const semaphore = yield* Semaphore.make(1);
    const memo = yield* Ref.make(Option.none<Buffer>());
    return semaphore.withPermit(
      Effect.gen(function* () {
        const known = yield* Ref.get(memo);
        if (Option.isSome(known)) return known.value;
        const key = yield* loadCursorKey(path);
        yield* Ref.set(memo, Option.some(key));
        return key;
      }),
    );
  });
