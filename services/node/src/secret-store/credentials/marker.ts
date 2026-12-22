import { constants } from "node:fs";
import { type FileHandle, open } from "node:fs/promises";
import { join } from "node:path";

import { Effect, FileSystem, Option, Schema, Scope } from "effect";
import * as SecureRandom from "effect/crypto/SecureRandom";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

/**
 * The profile's record that it chose managed storage. The Node writes it
 * before the first secret and keeps it for the life of the profile. It names
 * the backend, where that backend keeps the profile's secrets (the exact
 * keychain, or the directory of credential files) and the store identity that
 * tells this profile's items from any other's. A profile without one keeps
 * owner-private files. The marker records the choice and holds no secret, and
 * deleting it does not recover anything.
 */
export const SECRET_STORE_MARKER_FILE = "secret-store.json";

/** A marker takes under 300 bytes; a larger file is not one. */
const MARKER_MAXIMUM_BYTES = 1024;

/**
 * The longest credentials directory a marker names. The limit counts bytes,
 * not characters, so a path of multibyte characters reaches it sooner. The
 * store checks it before it activates, and the marker reader checks the same
 * number, so a marker the Node writes is a marker a restart reads.
 */
export const MAXIMUM_DIRECTORY_BYTES = 512;

const storeIdSchema = Schema.String.check(Schema.isPattern(/^[\w.-]{1,64}$/u));

const keychainMarkerSchema = Schema.Struct({
  backend: Schema.Literal("keychain"),
  keychainPath: Schema.String.check(Schema.isPattern(/^\/./u)),
  storeId: storeIdSchema,
  version: Schema.Literal(1),
});

const systemdCredsMarkerSchema = Schema.Struct({
  backend: Schema.Literal("systemd-creds"),
  directory: Schema.String.check(
    Schema.isPattern(/^\/./u),
    Schema.makeFilter(
      (path) => Buffer.byteLength(path) <= MAXIMUM_DIRECTORY_BYTES,
      {
        expected: `a path of at most ${String(MAXIMUM_DIRECTORY_BYTES)} bytes`,
      },
    ),
  ),
  storeId: storeIdSchema,
  version: Schema.Literal(1),
});

const markerSchema = Schema.Union([
  keychainMarkerSchema,
  systemdCredsMarkerSchema,
]);

export type KeychainMarker = typeof keychainMarkerSchema.Type;
export type SystemdCredsMarker = typeof systemdCredsMarkerSchema.Type;
export type SecretStoreMarker = typeof markerSchema.Type;

const decodeMarker = Schema.decodeUnknownEffect(
  Schema.fromJsonString(markerSchema),
  { onExcessProperty: "error" },
);

const corrupt = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_corrupt",
    "The secret store marker is invalid, so this Node fails closed instead of using local files. Restore the marker from a backup; deleting it does not recover the profile's secrets.",
  );

const markerFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    "The secret store marker could not be read or written. Check the profile's state directory and retry.",
  );

/**
 * The platform cannot cancel a write, sync or link once it submits the call.
 * An interrupt that lands during one waits for the call to settle and takes
 * effect before the next step, so the profile lock never frees while a call
 * is pending that could still change the profile directory.
 */
const native = <TValue, TError, TContext>(
  call: Effect.Effect<TValue, TError, TContext>,
) => Effect.uninterruptible(call);

const syncDirectory = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.scoped(
    fileSystem
      .open(path, { flag: "r" })
      .pipe(Effect.flatMap((directory) => native(directory.sync))),
  );

/** `FileSystem.open` takes no raw flags, so the no-follow open lifts `node:fs`. */
const readFlags =
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const errorCode = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error
    ? error.code
    : undefined;

const lift = <TValue>(attempt: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: markerFailure, try: attempt });

/**
 * Opens the marker itself in one step, so a swap after any earlier look has
 * nothing to race: `O_NOFOLLOW` refuses a link, even one to nothing, with
 * `ELOOP`, and `O_NONBLOCK` keeps a FIFO from blocking the open. A missing
 * file reads as no marker; every other failure fails closed.
 */
const openMarker = (path: string) =>
  Effect.tryPromise({
    catch: (error) => error,
    try: () => open(path, readFlags),
  }).pipe(
    Effect.asSome,
    Effect.catchIf(
      (error) => errorCode(error) === "ENOENT",
      () => Effect.succeedNone,
    ),
    Effect.mapError((error) =>
      errorCode(error) === "ELOOP" ? corrupt() : markerFailure(),
    ),
  );

/** Reads the open descriptor within the size bound; a non-file fails closed. */
const readOpened = (handle: FileHandle) =>
  Effect.gen(function* () {
    const info = yield* lift(() => handle.stat());
    if (!info.isFile() || info.size > MARKER_MAXIMUM_BYTES)
      return yield* Effect.fail(corrupt());
    const bytes = Buffer.alloc(MARKER_MAXIMUM_BYTES + 1);
    const { bytesRead } = yield* lift(() =>
      handle.read(bytes, 0, bytes.byteLength, 0),
    );
    if (bytesRead > MARKER_MAXIMUM_BYTES) return yield* Effect.fail(corrupt());
    return bytes.toString("utf8", 0, bytesRead);
  });

const readMarkerText = (stateDirectory: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const text = yield* Effect.acquireUseRelease(
      openMarker(join(stateDirectory, SECRET_STORE_MARKER_FILE)),
      (opened) =>
        Option.match(opened, {
          onNone: () => Effect.succeedNone,
          onSome: (handle) => readOpened(handle).pipe(Effect.asSome),
        }),
      (opened) =>
        Option.match(opened, {
          onNone: () => Effect.void,
          onSome: (handle) => lift(() => handle.close()).pipe(Effect.ignore),
        }),
    );
    if (Option.isSome(text))
      yield* syncDirectory(fileSystem, stateDirectory).pipe(
        Effect.mapError(markerFailure),
      );
    return text;
  });

/**
 * The profile's marker, or none for a profile that never chose managed
 * storage. A link, a directory, a FIFO or a file past the size bound in its
 * place fails closed instead of reading as none. A start syncs the directory
 * before it exposes the managed store: a crash after the link but before the
 * sync could leave a marker the next power loss would take.
 */
export const readSecretStoreMarker = (
  stateDirectory: string,
): Effect.Effect<
  Option.Option<SecretStoreMarker>,
  NodeRuntimeError,
  FileSystem.FileSystem
> =>
  Effect.gen(function* () {
    const text = yield* readMarkerText(stateDirectory);
    if (Option.isNone(text)) return Option.none();
    return Option.some(
      yield* decodeMarker(text.value).pipe(Effect.mapError(corrupt)),
    );
  });

type Publication = {
  readonly marker: SecretStoreMarker;
  readonly stateDirectory: string;
  readonly temporary: string;
};

/**
 * Creates the temporary file with the `wx` flags, which fail on a name
 * already taken, and keeps its descriptor in a scope of its own. The
 * publication owns the file from the moment this succeeds, so a taken name
 * fails here with nothing to remove.
 */
const createTemporary = (fileSystem: FileSystem.FileSystem, path: string) =>
  Effect.gen(function* () {
    const descriptor = yield* Scope.make();
    const file = yield* fileSystem
      .open(path, { flag: "wx", mode: 0o600 })
      .pipe(Scope.provide(descriptor));
    return { descriptor, file };
  });

/**
 * Writes and syncs the temporary file, links it into place and syncs the
 * directory. The release closes the descriptor, then removes the file the
 * publication created, whether the publication succeeded, failed or stopped.
 */
const publish = (
  fileSystem: FileSystem.FileSystem,
  { marker, stateDirectory, temporary }: Publication,
) =>
  Effect.acquireUseRelease(
    createTemporary(fileSystem, temporary),
    ({ file }) =>
      Effect.gen(function* () {
        yield* native(
          file.writeAll(
            new TextEncoder().encode(`${JSON.stringify(marker)}\n`),
          ),
        );
        yield* native(file.sync);
        yield* native(
          fileSystem.link(
            temporary,
            join(stateDirectory, SECRET_STORE_MARKER_FILE),
          ),
        );
        yield* syncDirectory(fileSystem, stateDirectory);
      }),
    ({ descriptor }, exit) =>
      Scope.close(descriptor, exit).pipe(
        Effect.andThen(fileSystem.remove(temporary).pipe(Effect.ignore)),
      ),
  );

/**
 * Writes the marker whole and durable, or not at all: the Node syncs a
 * temporary file and links it into place, so a crash leaves no half-written
 * marker, and the link fails if a marker exists, so a marker never gets
 * replaced. It runs in the caller's scope under the profile lock, with no
 * deadline of its own: a file system that stops answering stalls this step
 * as it stalls the lock and the database beside it. An interrupt reaches
 * every step between native calls, never a call itself. One that lands after
 * the link leaves a real marker, linked but not yet durable: the next start
 * syncs a marker it finds before it exposes the store.
 */
export const createSecretStoreMarker = (
  stateDirectory: string,
  marker: SecretStoreMarker,
): Effect.Effect<
  void,
  NodeRuntimeError,
  FileSystem.FileSystem | SecureRandom.SecureRandom
> =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const crypto = yield* SecureRandom.SecureRandom;
    const suffix = yield* crypto.uuidV4();
    const temporary = join(
      stateDirectory,
      `${SECRET_STORE_MARKER_FILE}.${suffix}.tmp`,
    );
    yield* publish(fileSystem, { marker, stateDirectory, temporary });
  }).pipe(Effect.mapError(markerFailure));
