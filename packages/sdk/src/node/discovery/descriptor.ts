import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { dirname } from "node:path";

import {
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
} from "@maiaos/protocol";
import type { LocalNodeProfileLocation } from "@maiaos/protocol/node-profile";
import * as Effect from "effect/Effect";

import {
  failTransport,
  LocalNodeTransportError,
  makeTransportError,
} from "./failure.js";
import {
  decodeJson,
  hasPrivateMode,
  isMissing,
  nodeAbsent,
  ownedByCurrentUser,
  sameFileSnapshot,
  utf8Decoder,
  validatePrivateDirectory,
} from "./private-files.js";

const validateDescriptorMetadata = Effect.fn(
  "LocalNodeDiscovery.validateDescriptorMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1n ||
    metadata.size <= 0n ||
    metadata.size > BigInt(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES)
  ) {
    return yield* failTransport(
      "discovery_invalid",
      "The Maia local connection descriptor is unsafe.",
    );
  }
  if (!ownedByCurrentUser(metadata) || !hasPrivateMode(metadata)) {
    return yield* failTransport(
      "discovery_invalid",
      "The Maia local connection descriptor is not private.",
    );
  }
});

const openDescriptor = Effect.fn("LocalNodeDiscovery.openDescriptor")(
  function* (
    path: string,
  ): Effect.fn.Return<FileHandle, LocalNodeTransportError> {
    const flags =
      constants.O_RDONLY |
      (process.platform === "win32"
        ? 0
        : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    return yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "discovery_invalid",
          "The Maia local connection descriptor is unavailable.",
        ),
      try: () => open(path, flags),
    });
  },
);

const closeDescriptor = Effect.fn("LocalNodeDiscovery.closeDescriptor")(
  function* (
    handle: FileHandle,
  ): Effect.fn.Return<void, LocalNodeTransportError> {
    yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "discovery_invalid",
          "The Maia local connection descriptor could not be closed.",
        ),
      try: () => handle.close(),
    });
  },
);

const readDescriptorChunk = (
  handle: FileHandle,
  bytes: Buffer,
  offset: number,
) =>
  Effect.tryPromise({
    catch: () =>
      makeTransportError(
        "discovery_invalid",
        "The Maia local connection descriptor could not be read.",
      ),
    try: () => handle.read(bytes, offset, bytes.byteLength - offset, offset),
  });

const readDescriptorBytes = Effect.fn("LocalNodeDiscovery.readDescriptorBytes")(
  function* (
    handle: FileHandle,
  ): Effect.fn.Return<Buffer, LocalNodeTransportError> {
    const bytes = Buffer.alloc(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES + 1);
    let offset = 0;
    let complete = false;
    yield* Effect.whileLoop({
      body: () => readDescriptorChunk(handle, bytes, offset),
      step: (result) => {
        complete = result.bytesRead === 0;
        offset += result.bytesRead;
      },
      while: () => !complete && offset < bytes.byteLength,
    });
    if (offset === 0 || offset > MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES) {
      bytes.fill(0);
      return yield* failTransport(
        "discovery_invalid",
        "The Maia local connection descriptor exceeds its resource limit.",
      );
    }
    return bytes.subarray(0, offset);
  },
);

const statDescriptorHandle = Effect.fn(
  "LocalNodeDiscovery.statDescriptorHandle",
)(function* (
  handle: FileHandle,
): Effect.fn.Return<BigIntStats, LocalNodeTransportError> {
  return yield* Effect.tryPromise({
    catch: () =>
      makeTransportError(
        "discovery_invalid",
        "The Maia local connection descriptor metadata is unavailable.",
      ),
    try: () => handle.stat({ bigint: true }),
  });
});

const descriptorChanged = (): LocalNodeTransportError =>
  makeTransportError(
    "discovery_invalid",
    "The Maia local connection descriptor changed while being read.",
  );

/** `whenMissing` is the error of a descriptor that is not there: before the read, no Node wrote one. */
const statDescriptorPath = Effect.fn("LocalNodeDiscovery.statDescriptorPath")(
  function* (
    path: string,
    whenMissing: () => LocalNodeTransportError = descriptorChanged,
  ): Effect.fn.Return<BigIntStats, LocalNodeTransportError> {
    return yield* Effect.tryPromise({
      catch: (error) =>
        isMissing(error) ? whenMissing() : descriptorChanged(),
      try: () => lstat(path, { bigint: true }),
    });
  },
);

const invalidDescriptor = () =>
  makeTransportError(
    "discovery_invalid",
    "The Maia Node API connection descriptor is invalid.",
  );

const decodeNodeApiDescriptor = Effect.fn("NodeApiDiscovery.decodeDescriptor")(
  function* (
    bytes: Buffer,
  ): Effect.fn.Return<NodeApiConnectionDescriptor, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: invalidDescriptor,
      try: () => utf8Decoder.decode(bytes),
    }).pipe(
      Effect.flatMap((text) =>
        Effect.mapError(decodeJson(text), invalidDescriptor),
      ),
      Effect.flatMap((value) =>
        Effect.try({
          catch: invalidDescriptor,
          try: () => nodeApiConnectionDescriptorSchema.parse(value),
        }),
      ),
      Effect.ensuring(Effect.sync(() => bytes.fill(0))),
    );
  },
);

const readNodeApiDescriptorHandle = Effect.fn(
  "NodeApiDiscovery.readDescriptorHandle",
)(function* (
  path: string,
  handle: FileHandle,
): Effect.fn.Return<NodeApiConnectionDescriptor, LocalNodeTransportError> {
  const before = yield* statDescriptorHandle(handle);
  yield* validateDescriptorMetadata(before);
  if (before.size > BigInt(MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES)) {
    return yield* failTransport(
      "discovery_invalid",
      "The Maia Node API connection descriptor exceeds its resource limit.",
    );
  }
  const bytes = yield* readDescriptorBytes(handle);
  const after = yield* statDescriptorHandle(handle);
  yield* validateDescriptorMetadata(after);
  const current = yield* statDescriptorPath(path);
  yield* validateDescriptorMetadata(current);
  if (!sameFileSnapshot(before, after) || !sameFileSnapshot(after, current)) {
    bytes.fill(0);
    return yield* failTransport(
      "discovery_invalid",
      "The Maia Node API connection descriptor changed while being read.",
    );
  }
  return yield* decodeNodeApiDescriptor(bytes);
});

export const readNodeApiDescriptor = Effect.fn(
  "NodeApiDiscovery.readDescriptor",
)(function* (
  path: string,
): Effect.fn.Return<NodeApiConnectionDescriptor, LocalNodeTransportError> {
  yield* validatePrivateDirectory(dirname(path)).pipe(
    Effect.mapError((error) => {
      if (error.nodeAbsent === true) return error;
      return error.folderUnusable === true
        ? new LocalNodeTransportError({
            folderUnusable: true,
            message:
              "The Maia Node API connection directory cannot be created: a part of its path is a file.",
            reason: "discovery_invalid",
          })
        : makeTransportError(
            "discovery_invalid",
            "The Maia Node API connection directory is unsafe.",
          );
    }),
  );
  const beforeOpen = yield* statDescriptorPath(path, nodeAbsent);
  yield* validateDescriptorMetadata(beforeOpen);
  return yield* Effect.acquireUseRelease(
    openDescriptor(path),
    (handle) => readNodeApiDescriptorHandle(path, handle),
    closeDescriptor,
  );
});

export const validateDiscoveredNodeApiDescriptor = Effect.fn(
  "NodeApiDiscovery.validateDescriptor",
)(function* (
  descriptor: NodeApiConnectionDescriptor,
  expected: LocalNodeProfileLocation,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    descriptor.profile !== expected.profile ||
    descriptor.credentialPath !== expected.credentialPath
  ) {
    return yield* failTransport(
      "discovery_invalid",
      "The Maia Node API connection descriptor does not match its profile.",
    );
  }
});
