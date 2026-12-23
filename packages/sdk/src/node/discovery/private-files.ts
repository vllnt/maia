import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";

import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import { LocalNodeTransportError, makeTransportError } from "./failure.js";

const PRIVATE_MODE_MASK = 0o077;

export const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

export const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

export const isMissing = (error: unknown): boolean =>
  Predicate.hasProperty(error, "code") && error.code === "ENOENT";

/** A Node creates its folder and its descriptor on start: without one, none runs. */
export const nodeAbsent = (): LocalNodeTransportError =>
  new LocalNodeTransportError({
    message: "No Maia Node is running for this profile.",
    nodeAbsent: true,
    reason: "transport_failed",
  });

/** A part of the path is a file, so no Node can ever create the folder. */
const isUnderFile = (error: unknown): boolean =>
  Predicate.hasProperty(error, "code") && error.code === "ENOTDIR";

const folderUnusable = (message: string): LocalNodeTransportError =>
  new LocalNodeTransportError({
    folderUnusable: true,
    message,
    reason: "endpoint_invalid",
  });

export const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

export const hasPrivateMode = (metadata: BigIntStats): boolean =>
  process.platform === "win32" ||
  (Number(metadata.mode) & PRIVATE_MODE_MASK) === 0;

/** Why `metadata` names no folder Maia can use: a link, or a file, which no Node can replace. */
const folderKindError = (
  metadata: BigIntStats,
): LocalNodeTransportError | undefined => {
  if (metadata.isSymbolicLink())
    return makeTransportError(
      "endpoint_invalid",
      "A Maia local transport directory is unsafe.",
    );
  if (!metadata.isDirectory())
    return folderUnusable("A Maia local transport directory is a file.");
  return undefined;
};

/** The error for a transport directory that `lstat` could not read. */
const directoryReadError = (error: unknown): LocalNodeTransportError => {
  if (isMissing(error)) return nodeAbsent();
  if (isUnderFile(error))
    return folderUnusable("A Maia local transport directory is under a file.");
  return makeTransportError(
    "endpoint_invalid",
    "A Maia local transport directory is unavailable.",
  );
};

const validatePrivateDirectoryMetadata = Effect.fn(
  "LocalNodeTransport.validatePrivateDirectoryMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  const kind = folderKindError(metadata);
  if (kind !== undefined) return yield* Effect.fail(kind);
  if (!ownedByCurrentUser(metadata)) {
    return yield* Effect.fail(
      makeTransportError(
        "endpoint_invalid",
        "A Maia local transport directory has an invalid owner.",
      ),
    );
  }
  if (!hasPrivateMode(metadata)) {
    return yield* Effect.fail(
      makeTransportError(
        "endpoint_invalid",
        "A Maia local transport directory is not private.",
      ),
    );
  }
});

export const validatePrivateDirectory = Effect.fn(
  "LocalNodeTransport.validatePrivateDirectory",
)(function* (path: string): Effect.fn.Return<void, LocalNodeTransportError> {
  const metadata = yield* Effect.tryPromise({
    catch: directoryReadError,
    try: () => lstat(path, { bigint: true }),
  });

  yield* validatePrivateDirectoryMetadata(metadata);
});

export const sameFileSnapshot = (
  left: BigIntStats,
  right: BigIntStats,
): boolean =>
  left.dev === right.dev &&
  left.ino === right.ino &&
  left.size === right.size &&
  left.ctimeNs === right.ctimeNs &&
  left.mtimeNs === right.mtimeNs;

/**
 * Where a no-follow read stopped: `unsafe` is a path that is no regular file
 * within the byte bound, and `changed` a file replaced during the read.
 */
export type NoFollowReadStep =
  "changed" | "close" | "open" | "read" | "stat" | "unsafe";

/** One no-follow read: the path, its byte bound, and the caller's decoder and errors. */
export type NoFollowReadOptions<TValue, TError> = {
  /** A further check of the metadata, run each time the read inspects the file. */
  readonly check?: (metadata: BigIntStats) => Effect.Effect<void, TError>;
  /** Turns the bytes into the value; the read zeroes the bytes when it ends. */
  readonly decode: (bytes: Buffer) => Effect.Effect<TValue, TError>;
  /** The caller's error for the step that stopped the read. */
  readonly fail: (step: NoFollowReadStep) => TError;
  readonly maxBytes: number;
  readonly path: string;
};

const NO_FOLLOW_FLAGS =
  constants.O_RDONLY |
  (process.platform === "win32"
    ? 0
    : constants.O_NOFOLLOW | constants.O_NONBLOCK);

const readBounded = Effect.fn("NoFollowRead.readBounded")(function* <TError>(
  handle: FileHandle,
  maxBytes: number,
  fail: (step: NoFollowReadStep) => TError,
): Effect.fn.Return<Buffer, TError> {
  const bytes = Buffer.alloc(maxBytes + 1);
  let offset = 0;
  let complete = false;
  yield* Effect.whileLoop({
    body: () =>
      Effect.tryPromise({
        catch: () => fail("read"),
        try: () =>
          handle.read(bytes, offset, bytes.byteLength - offset, offset),
      }),
    step: (result) => {
      complete = result.bytesRead === 0;
      offset += result.bytesRead;
    },
    while: () => !complete && offset < bytes.byteLength,
  });
  return bytes.subarray(0, offset);
});

const readNoFollowHandle = Effect.fn("NoFollowRead.readHandle")(function* <
  TValue,
  TError,
>(
  handle: FileHandle,
  { check, decode, fail, maxBytes, path }: NoFollowReadOptions<TValue, TError>,
): Effect.fn.Return<TValue, TError> {
  const accept = (metadata: BigIntStats) =>
    metadata.isFile() && metadata.size <= BigInt(maxBytes)
      ? (check?.(metadata) ?? Effect.void)
      : Effect.fail(fail("unsafe"));
  const inspect = Effect.tryPromise({
    catch: () => fail("stat"),
    try: () => handle.stat({ bigint: true }),
  }).pipe(Effect.tap(accept));
  const before = yield* inspect;
  const bytes = yield* readBounded(handle, maxBytes, fail);
  return yield* Effect.gen(function* () {
    const after = yield* inspect;
    const current = yield* Effect.tryPromise({
      catch: () => fail("changed"),
      try: () => lstat(path, { bigint: true }),
    }).pipe(Effect.tap(accept));
    if (!sameFileSnapshot(before, after) || !sameFileSnapshot(after, current))
      return yield* Effect.fail(fail("changed"));
    return yield* decode(bytes);
  }).pipe(Effect.ensuring(Effect.sync(() => bytes.fill(0))));
});

/**
 * Reads one regular file of at most `maxBytes` without following a symbolic
 * link at its path. It opens the path no-follow, reads from the open file,
 * and decodes the bytes when the open file and the path are the same
 * unchanged file before and after the read. The caller resolves the folder.
 */
export const readFileNoFollow = Effect.fn("NoFollowRead.readFile")(function* <
  TValue,
  TError,
>(
  options: NoFollowReadOptions<TValue, TError>,
): Effect.fn.Return<TValue, TError> {
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      catch: () => options.fail("open"),
      try: () => open(options.path, NO_FOLLOW_FLAGS),
    }),
    (handle) => readNoFollowHandle(handle, options),
    (handle) =>
      Effect.tryPromise({
        catch: () => options.fail("close"),
        try: () => handle.close(),
      }),
  );
});
