import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";
import {
  Clock,
  Crypto,
  Effect,
  FileSystem,
  Option,
  type PlatformError,
  Redacted,
  Schedule,
} from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";
import {
  gatewayKeyRef,
  type SecretRef,
  type SecretStoreService,
} from "../../secret-store/index.js";

/**
 * Custody of a gateway API key: one owner-private file in the Connection's
 * Maia-managed root, under the rules the Node applies to `auth.json` (a
 * regular file, mode 0600, one hard link, no symbolic link). The key is
 * written once and never logged, journaled or returned; callers hold it as
 * `Redacted` until it reaches a worker's environment or an HTTP header, the
 * two places it may go.
 */
export const GATEWAY_KEY_FILE_NAME = "gateway-key";
const MAXIMUM_KEY_FILE_BYTES = 8 * 1024;
const MAXIMUM_KEY_BYTES = 4096;
const keyPattern = /^[!-~]{8,4096}$/u;
const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
const createFlags =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
const readFlags = constants.O_RDONLY | noFollow;

const unsafeKey = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The gateway API key is missing or unsafe, so this gateway connection fails closed: disable it with 'maia connection disable' and run 'maia login gateway' with a new name.",
  );
const storeFailure = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "storage_failed",
    "The gateway API key could not be stored; run the same command again to finish.",
  );

const ownedByUser = (metadata: Stats): boolean =>
  typeof process.getuid !== "function" || metadata.uid === process.getuid();

const isPrivateDirectory = (metadata: Stats): boolean =>
  metadata.isDirectory() &&
  !metadata.isSymbolicLink() &&
  ownedByUser(metadata) &&
  (process.platform === "win32" || (metadata.mode & 0o077) === 0);

const isPrivateKeyFile = (metadata: Stats): boolean =>
  metadata.isFile() &&
  !metadata.isSymbolicLink() &&
  metadata.nlink === 1 &&
  ownedByUser(metadata) &&
  metadata.size <= MAXIMUM_KEY_FILE_BYTES &&
  (process.platform === "win32" || (metadata.mode & 0o777) === 0o600);

const sameFile = (left: Stats, right: Stats): boolean =>
  left.dev === right.dev && left.ino === right.ino;

const requirePrivateRoot = (root: string, failure: () => NodeRuntimeError) =>
  Effect.tryPromise({ catch: failure, try: () => lstat(root) }).pipe(
    Effect.filterOrFail(isPrivateDirectory, failure),
  );

const closeHandle = (handle: FileHandle) =>
  Effect.tryPromise({
    catch: storeFailure,
    try: () => handle.close(),
  }).pipe(Effect.ignore);

const promised = <TValue>(try_: () => Promise<TValue>) =>
  Effect.tryPromise({ catch: storeFailure, try: try_ });

const writeKey = (handle: FileHandle, key: Redacted.Redacted) =>
  promised(() => handle.writeFile(`${Redacted.value(key)}\n`, "utf8")).pipe(
    Effect.andThen(promised(() => handle.chmod(0o600))),
    Effect.andThen(promised(() => handle.sync())),
  );

const readVerified = (handle: FileHandle, linked: Stats) =>
  Effect.tryPromise({ catch: unsafeKey, try: () => handle.stat() }).pipe(
    Effect.filterOrFail(
      (opened) => isPrivateKeyFile(opened) && sameFile(opened, linked),
      unsafeKey,
    ),
    Effect.andThen(
      Effect.tryPromise({ catch: unsafeKey, try: () => handle.readFile() }),
    ),
  );

const decodeKey = (bytes: Uint8Array) =>
  Effect.try({
    catch: unsafeKey,
    try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  }).pipe(
    Effect.map((text) => (text.endsWith("\n") ? text.slice(0, -1) : text)),
    Effect.filterOrFail((text) => keyPattern.test(text), unsafeKey),
    Effect.map((text) => Redacted.make(text)),
  );

/** Reads the key back with the same checks; anything unexpected fails closed. */
export const readGatewayKey = Effect.fn("GatewayKey.read")(function* (
  root: string,
) {
  yield* requirePrivateRoot(root, unsafeKey);
  const path = join(root, GATEWAY_KEY_FILE_NAME);
  const linked = yield* Effect.tryPromise({
    catch: unsafeKey,
    try: () => lstat(path),
  }).pipe(Effect.filterOrFail(isPrivateKeyFile, unsafeKey));
  const bytes = yield* Effect.acquireUseRelease(
    Effect.tryPromise({ catch: unsafeKey, try: () => open(path, readFlags) }),
    (handle) => readVerified(handle, linked),
    closeHandle,
  );
  return yield* decodeKey(bytes);
});

const TEMPORARY_PREFIX = `${GATEWAY_KEY_FILE_NAME}.`;
const TEMPORARY_SUFFIX = ".tmp";
const isTemporary = (name: string): boolean =>
  name.startsWith(TEMPORARY_PREFIX) && name.endsWith(TEMPORARY_SUFFIX);

const isAlreadyExists = (error: PlatformError.PlatformError): boolean =>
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
) =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const names = yield* fileSystem.readDirectory(root);
    yield* Effect.forEach(
      names.filter(isTemporary).map((name) => join(root, name)),
      (path) =>
        isStale(fileSystem, path, now).pipe(
          Effect.flatMap((stale) =>
            stale ? fileSystem.remove(path) : Effect.void,
          ),
        ),
      { discard: true },
    );
  }).pipe(Effect.mapError(storeFailure));

/**
 * A concurrent store holds a second link to the key until it removes its
 * temporary file, so a read retries briefly before it fails closed.
 */
const readSettledKey = (root: string) =>
  readGatewayKey(root).pipe(
    Effect.retry({ schedule: Schedule.spaced("25 millis"), times: 8 }),
  );

const writeTemporary = (path: string, key: Redacted.Redacted) =>
  Effect.acquireUseRelease(
    promised(() => open(path, createFlags, 0o600)),
    (handle) => writeKey(handle, key),
    closeHandle,
  );

/** Makes the new directory entry durable; Windows has no directory handle. */
const syncDirectory = (root: string) =>
  process.platform === "win32"
    ? Effect.void
    : Effect.acquireUseRelease(
        promised(() => open(root, constants.O_RDONLY | noFollow)),
        (handle) => promised(() => handle.sync()),
        closeHandle,
      );

/**
 * Writes the key to a fresh temporary file, syncs it, then links it onto
 * `gateway-key`. The link fails if a key exists, so the first key stays and
 * a reader never sees a partial file. Returns what it did.
 */
const linkNewKey = Effect.fn("GatewayKey.link")(function* (
  root: string,
  key: Redacted.Redacted,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const crypto = yield* Crypto.Crypto;
  const suffix = yield* crypto.randomUUIDv4.pipe(Effect.mapError(storeFailure));
  const temporary = join(
    root,
    `${TEMPORARY_PREFIX}${suffix}${TEMPORARY_SUFFIX}`,
  );
  const linked = yield* writeTemporary(temporary, key).pipe(
    Effect.andThen(
      fileSystem.link(temporary, join(root, GATEWAY_KEY_FILE_NAME)).pipe(
        Effect.as(true),
        Effect.catchIf(isAlreadyExists, () => Effect.succeed(false)),
        Effect.mapError(storeFailure),
      ),
    ),
    Effect.ensuring(fileSystem.remove(temporary).pipe(Effect.ignore)),
  );
  yield* syncDirectory(root);
  return linked;
});

/**
 * Stores the key unless the Connection already holds a valid one, so a
 * retried creation never replaces the first key. Returns what it did.
 */
export const storeGatewayKey = Effect.fn("GatewayKey.store")(function* (
  root: string,
  key: Redacted.Redacted,
) {
  yield* requirePrivateRoot(root, storeFailure);
  const fileSystem = yield* FileSystem.FileSystem;
  yield* removeStaleTemporaries(fileSystem, root);
  const stored = yield* linkNewKey(root, key);
  yield* readSettledKey(root);
  return stored ? ("stored" as const) : ("kept" as const);
});

const SAFE_CONNECTION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;

const rootOf = (
  accountsDirectory: string,
  ref: SecretRef,
): Effect.Effect<string, NodeRuntimeError> =>
  ref.scope === "connection" &&
  ref.name === GATEWAY_KEY_FILE_NAME &&
  SAFE_CONNECTION_ID.test(ref.id)
    ? Effect.succeed(join(accountsDirectory, ref.id))
    : Effect.fail(
        makeNodeRuntimeError(
          "storage_failed",
          "The owner-only file store holds gateway keys only.",
        ),
      );

const putKey = (
  accountsDirectory: string,
  ref: SecretRef,
  value: Redacted.Redacted,
) =>
  Redacted.value(value).length > MAXIMUM_KEY_BYTES
    ? Effect.fail(
        makeNodeRuntimeError(
          "configuration_invalid",
          `The gateway API key is over the ${String(MAXIMUM_KEY_BYTES)}-byte limit of the owner-only file store.`,
        ),
      )
    : rootOf(accountsDirectory, ref).pipe(
        Effect.flatMap((root) => storeGatewayKey(root, value)),
      );

/**
 * This file custody as a `SecretStore`: each Connection's key sits in the
 * Connection's own root under `accountsDirectory`, as it always has. It
 * refuses any name but the gateway key, any id that could leave that
 * directory and any key over the size bound, before it writes. The caller
 * supplies the file system and the random source, and the store keeps them.
 */
export const makeGatewayFileSecretStore = (
  accountsDirectory: string,
): Effect.Effect<
  SecretStoreService,
  never,
  Crypto.Crypto | FileSystem.FileSystem
> =>
  Effect.context<Crypto.Crypto | FileSystem.FileSystem>().pipe(
    Effect.map((services): SecretStoreService => ({
      get: (ref) =>
        rootOf(accountsDirectory, ref).pipe(Effect.flatMap(readGatewayKey)),
      maximumBytes: MAXIMUM_KEY_BYTES,
      put: (ref, value) =>
        putKey(accountsDirectory, ref, value).pipe(
          Effect.provideContext(services),
        ),
    })),
  );

/** Where a gateway Connection sends requests, with its key read now. */
export type GatewayAccess = {
  readonly baseUrl: string;
  readonly key: Redacted.Redacted;
};

/**
 * The gateway a Connection names with its stored key; none for a vendor
 * account. An incomplete record, a Node with no secret store or an
 * unreadable key fails closed.
 */
export const readGatewayAccess = (
  secrets: SecretStoreService | undefined,
  connection: Connection,
): Effect.Effect<Option.Option<GatewayAccess>, NodeRuntimeError> => {
  if (connection.executor !== "gateway") return Effect.succeedNone;
  const { configRoot, connectionId, gateway } = connection;
  if (gateway === undefined || configRoot.kind !== "maia-managed")
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway connection record is incomplete.",
      ),
    );
  if (secrets === undefined)
    return Effect.fail(
      makeNodeRuntimeError(
        "command_not_implemented",
        "This Node has no secret store for gateway keys.",
      ),
    );
  return secrets
    .get(gatewayKeyRef(connectionId))
    .pipe(Effect.map((key) => Option.some({ baseUrl: gateway.baseUrl, key })));
};
