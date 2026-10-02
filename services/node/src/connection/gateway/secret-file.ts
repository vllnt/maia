import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { join } from "node:path";

import type { Connection } from "@maiaos/protocol";
import { Effect, Option, Redacted } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../runtime/errors/index.js";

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
const keyPattern = /^[!-~]{8,4096}$/u;
const noFollow = process.platform === "win32" ? 0 : constants.O_NOFOLLOW;
const createFlags =
  constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow;
const readFlags = constants.O_RDONLY | noFollow;

const unsafeKey = (): NodeRuntimeError =>
  makeNodeRuntimeError(
    "configuration_invalid",
    "The gateway API key is missing or unsafe: run 'maia login gateway' again for a new connection.",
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

const alreadyExists = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "EEXIST";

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

/**
 * Stores the key unless the Connection already holds a valid one, so a
 * retried creation never replaces the first key. Returns what it did.
 */
export const storeGatewayKey = Effect.fn("GatewayKey.store")(function* (
  root: string,
  key: Redacted.Redacted,
) {
  yield* requirePrivateRoot(root, storeFailure);
  const path = join(root, GATEWAY_KEY_FILE_NAME);
  const created = yield* Effect.tryPromise({
    catch: (error) => (alreadyExists(error) ? "exists" : storeFailure()),
    try: () => open(path, createFlags, 0o600),
  }).pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (error): error is "exists" => error === "exists",
      () => Effect.succeed(Option.none<FileHandle>()),
    ),
  );
  if (Option.isNone(created))
    return yield* readGatewayKey(root).pipe(Effect.as("kept" as const));
  yield* writeKey(created.value, key).pipe(
    Effect.ensuring(closeHandle(created.value)),
  );
  return "stored" as const;
});

/** Where a gateway Connection sends requests, with its key read now. */
export type GatewayAccess = {
  readonly baseUrl: string;
  readonly key: Redacted.Redacted;
};

/**
 * The gateway a Connection names with its stored key; none for a vendor
 * account. An incomplete record or an unreadable key fails closed.
 */
export const readGatewayAccess = (
  connection: Connection,
): Effect.Effect<Option.Option<GatewayAccess>, NodeRuntimeError> => {
  if (connection.executor !== "gateway") return Effect.succeedNone;
  const { configRoot, gateway } = connection;
  if (gateway === undefined || configRoot.kind !== "maia-managed")
    return Effect.fail(
      makeNodeRuntimeError(
        "storage_corrupt",
        "The gateway connection record is incomplete.",
      ),
    );
  return readGatewayKey(configRoot.path).pipe(
    Effect.map((key) => Option.some({ baseUrl: gateway.baseUrl, key })),
  );
};
