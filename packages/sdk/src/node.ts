import { randomUUID } from "node:crypto";
import {
  type BigIntStats,
  close as closeFileDescriptor,
  constants,
  fstat as inspectFileDescriptor,
  read as readFileDescriptor,
  type Stats,
} from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { dirname } from "node:path";

import {
  type InvocationContextShowResult,
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeTokenSchema,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
  type SessionInboxAckParameters,
  type SessionInboxAckResult,
  type SessionInboxCheckParameters,
  type SessionInboxCheckResult,
  type SessionMessageSendParameters,
  type SessionMessageSendResult,
} from "@maiaos/protocol";
import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import * as Effect from "effect/Effect";

import {
  type LocalNodeClient,
  type LocalNodeStatusResult,
  MaiaClientError,
} from "./index.js";
import { createNodeApiClient, type NodeApiConnection } from "./node-api.js";

export {
  createNodeApiClient,
  createNodeApiTransport,
  type NodeApiConnection,
  type NodeApiCredential,
  type NodeApiObservationOptions,
  type NodeApiObservationRequest,
  type NodeApiTransportOptions,
  subscribeNodeApiObservations,
} from "./node-api.js";

const INVOCATION_ATTACHMENT_CREDENTIAL_BYTES = 32;
const INVOCATION_ATTACHMENT_DESCRIPTOR = 3;
const INVOCATION_ATTACHMENT_READ_DEADLINE = "1 second";
const MAX_CREDENTIAL_FILE_BYTES = LOCAL_NODE_TOKEN_LENGTH + 1;
const NEWLINE_BYTE = 10;
const PRIVATE_MODE_MASK = 0o077;
const REQUEST_DEADLINE_MS = 5000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

type LocalNodeTransportErrorReason =
  | "credential_invalid"
  | "deadline_exceeded"
  | "discovery_invalid"
  | "endpoint_invalid"
  | "outcome_unknown"
  | "saturated"
  | "transport_failed";

class LocalNodeTransportError extends Error {
  public readonly _tag = "LocalNodeTransportError";

  public constructor(
    public readonly reason: LocalNodeTransportErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "LocalNodeTransportError";
  }
}

const makeTransportError = (
  reason: LocalNodeTransportErrorReason,
  message: string,
): LocalNodeTransportError => new LocalNodeTransportError(reason, message);

const failTransport = (
  reason: LocalNodeTransportErrorReason,
  message: string,
): Effect.Effect<never, LocalNodeTransportError> =>
  Effect.fail(makeTransportError(reason, message));

const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const hasPrivateMode = (metadata: BigIntStats): boolean =>
  process.platform === "win32" ||
  (Number(metadata.mode) & PRIVATE_MODE_MASK) === 0;

const validatePrivateDirectoryMetadata = Effect.fn(
  "LocalNodeTransport.validatePrivateDirectoryMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    return yield* Effect.fail(
      makeTransportError(
        "endpoint_invalid",
        "A Maia local transport directory is unsafe.",
      ),
    );
  }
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

const validatePrivateDirectory = Effect.fn(
  "LocalNodeTransport.validatePrivateDirectory",
)(function* (path: string): Effect.fn.Return<void, LocalNodeTransportError> {
  const metadata = yield* Effect.tryPromise({
    catch: () =>
      makeTransportError(
        "endpoint_invalid",
        "A Maia local transport directory is unavailable.",
      ),
    try: () => lstat(path, { bigint: true }),
  });

  yield* validatePrivateDirectoryMetadata(metadata);
});

const sameFileSnapshot = (left: BigIntStats, right: BigIntStats): boolean =>
  left.dev === right.dev &&
  left.ino === right.ino &&
  left.size === right.size &&
  left.ctimeNs === right.ctimeNs &&
  left.mtimeNs === right.mtimeNs;

const validateCredentialMetadata = Effect.fn(
  "LocalNodeTransport.validateCredentialMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    !metadata.isFile() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1n ||
    metadata.size > BigInt(MAX_CREDENTIAL_FILE_BYTES)
  ) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential is unsafe.",
    );
  }
  if (!ownedByCurrentUser(metadata)) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential has an invalid owner.",
    );
  }
  if (!hasPrivateMode(metadata)) {
    return yield* failTransport(
      "credential_invalid",
      "The Maia local credential is not private.",
    );
  }
});

const readBoundedCredential = Effect.fn(
  "LocalNodeTransport.readBoundedCredential",
)(function* (
  handle: FileHandle,
): Effect.fn.Return<Buffer, LocalNodeTransportError> {
  const bytes = Buffer.alloc(MAX_CREDENTIAL_FILE_BYTES + 1);
  let offset = 0;
  let complete = false;
  yield* Effect.whileLoop({
    body: () =>
      Effect.tryPromise({
        catch: () =>
          makeTransportError(
            "credential_invalid",
            "The Maia local credential could not be read.",
          ),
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

const decodeCredential = Effect.fn("LocalNodeTransport.decodeCredential")(
  function* (bytes: Buffer): Effect.fn.Return<string, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: () =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential is invalid.",
        ),
      try: () => {
        if (
          bytes.byteLength !== MAX_CREDENTIAL_FILE_BYTES ||
          bytes[MAX_CREDENTIAL_FILE_BYTES - 1] !== NEWLINE_BYTE
        ) {
          throw new Error("Invalid local credential framing.");
        }
        const token = utf8Decoder.decode(
          bytes.subarray(0, LOCAL_NODE_TOKEN_LENGTH),
        );
        return localNodeTokenSchema.parse(token);
      },
    });
  },
);

const statCredentialHandle = Effect.fn(
  "LocalNodeTransport.statCredentialHandle",
)(function* (
  handle: FileHandle,
): Effect.fn.Return<BigIntStats, LocalNodeTransportError> {
  return yield* Effect.tryPromise({
    catch: () =>
      makeTransportError(
        "credential_invalid",
        "The Maia local credential metadata is unavailable.",
      ),
    try: () => handle.stat({ bigint: true }),
  });
});

const statCredentialPath = Effect.fn("LocalNodeTransport.statCredentialPath")(
  function* (
    credentialPath: string,
  ): Effect.fn.Return<BigIntStats, LocalNodeTransportError> {
    return yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential changed while being read.",
        ),
      try: () => lstat(credentialPath, { bigint: true }),
    });
  },
);

type CredentialSnapshotInput = {
  readonly before: BigIntStats;
  readonly bytes: Buffer;
  readonly credentialPath: string;
  readonly handle: FileHandle;
};

const validateCredentialSnapshot = Effect.fn(
  "LocalNodeTransport.validateCredentialSnapshot",
)(function* (
  input: CredentialSnapshotInput,
): Effect.fn.Return<string, LocalNodeTransportError> {
  const after = yield* statCredentialHandle(input.handle);
  yield* validateCredentialMetadata(after);
  const current = yield* statCredentialPath(input.credentialPath);
  yield* validateCredentialMetadata(current);
  if (
    !sameFileSnapshot(input.before, after) ||
    !sameFileSnapshot(after, current)
  ) {
    return yield* Effect.fail(
      makeTransportError(
        "credential_invalid",
        "The Maia local credential changed while being read.",
      ),
    );
  }
  return yield* decodeCredential(input.bytes);
});

const readCredentialHandle = Effect.fn(
  "LocalNodeTransport.readCredentialHandle",
)(function* (
  credentialPath: string,
  handle: FileHandle,
): Effect.fn.Return<string, LocalNodeTransportError> {
  const before = yield* statCredentialHandle(handle);
  yield* validateCredentialMetadata(before);
  const bytes = yield* readBoundedCredential(handle);
  return yield* validateCredentialSnapshot({
    before,
    bytes,
    credentialPath,
    handle,
  }).pipe(Effect.ensuring(Effect.sync(() => bytes.fill(0))));
});

const openCredential = Effect.fn("LocalNodeTransport.openCredential")(
  function* (
    credentialPath: string,
  ): Effect.fn.Return<FileHandle, LocalNodeTransportError> {
    const flags =
      constants.O_RDONLY |
      (process.platform === "win32"
        ? 0
        : constants.O_NOFOLLOW | constants.O_NONBLOCK);
    return yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential is unavailable.",
        ),
      try: () => open(credentialPath, flags),
    });
  },
);

const closeCredential = Effect.fn("LocalNodeTransport.closeCredential")(
  function* (
    handle: FileHandle,
  ): Effect.fn.Return<void, LocalNodeTransportError> {
    yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential could not be closed.",
        ),
      try: () => handle.close(),
    });
  },
);

const readCredential = Effect.fn("LocalNodeTransport.readCredential")(
  function* (
    credentialPath: string,
  ): Effect.fn.Return<string, LocalNodeTransportError> {
    yield* validatePrivateDirectory(dirname(credentialPath)).pipe(
      Effect.mapError(() =>
        makeTransportError(
          "credential_invalid",
          "The Maia local credential directory is unsafe.",
        ),
      ),
    );
    return yield* Effect.acquireUseRelease(
      openCredential(credentialPath),
      (handle) => readCredentialHandle(credentialPath, handle),
      closeCredential,
    );
  },
);

const encodeInvocationCredential = (credential: Uint8Array): string => {
  const copy = Buffer.from(credential);
  try {
    return copy.toString("base64url");
  } finally {
    copy.fill(0);
  }
};

const inheritedAttachmentError = () =>
  makeTransportError(
    "credential_invalid",
    "The inherited Invocation attachment is invalid or unavailable.",
  );

const inspectInheritedAttachment = (): Effect.Effect<
  Stats,
  LocalNodeTransportError
> =>
  Effect.callback((resume) => {
    inspectFileDescriptor(
      INVOCATION_ATTACHMENT_DESCRIPTOR,
      (error, metadata) => {
        resume(
          error === null
            ? Effect.succeed(metadata)
            : Effect.fail(inheritedAttachmentError()),
        );
      },
    );
  });

const readInheritedChunk = Effect.fn("LocalNodeAttachment.readChunk")(
  function* (
    buffer: Buffer,
    offset: number,
    length: number,
  ): Effect.fn.Return<number, LocalNodeTransportError> {
    return yield* Effect.callback<number, LocalNodeTransportError>((resume) => {
      readFileDescriptor(
        INVOCATION_ATTACHMENT_DESCRIPTOR,
        { buffer, length, offset },
        (error, bytesRead) => {
          resume(
            error === null
              ? Effect.succeed(bytesRead)
              : Effect.fail(inheritedAttachmentError()),
          );
        },
      );
    });
  },
);

const fillInheritedCredential = (
  buffer: Buffer,
  offset = 0,
): Effect.Effect<void, LocalNodeTransportError> =>
  offset === buffer.byteLength
    ? Effect.void
    : readInheritedChunk(buffer, offset, buffer.byteLength - offset).pipe(
        Effect.flatMap((bytesRead) =>
          bytesRead === 0
            ? Effect.fail(inheritedAttachmentError())
            : fillInheritedCredential(buffer, offset + bytesRead),
        ),
      );

const closeInheritedAttachment = (): Effect.Effect<void> =>
  Effect.callback((resume) => {
    closeFileDescriptor(INVOCATION_ATTACHMENT_DESCRIPTOR, () => {
      resume(Effect.void);
    });
  });

const readInheritedAttachmentCredential = Effect.fn(
  "LocalNodeAttachment.readCredential",
)(function* (): Effect.fn.Return<Uint8Array, LocalNodeTransportError> {
  const metadata = yield* inspectInheritedAttachment();
  if (!metadata.isFIFO()) return yield* Effect.fail(inheritedAttachmentError());
  const credential = Buffer.alloc(INVOCATION_ATTACHMENT_CREDENTIAL_BYTES);
  const extra = Buffer.alloc(1);
  return yield* Effect.gen(function* () {
    yield* fillInheritedCredential(credential);
    const extraBytes = yield* readInheritedChunk(extra, 0, 1);
    if (extraBytes !== 0) return yield* Effect.fail(inheritedAttachmentError());
    return Uint8Array.from(credential);
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        credential.fill(0);
        extra.fill(0);
      }),
    ),
  );
});

const acquireInheritedAttachmentCredential = () =>
  Effect.acquireUseRelease(
    Effect.void,
    () =>
      readInheritedAttachmentCredential().pipe(
        Effect.timeoutOrElse({
          duration: INVOCATION_ATTACHMENT_READ_DEADLINE,
          orElse: () => Effect.fail(inheritedAttachmentError()),
        }),
      ),
    () => closeInheritedAttachment(),
  );

export type LocalNodeDiscoveryOptions = {
  readonly profile?: string;
  readonly runtimeRootOverride?: string;
  readonly signal?: AbortSignal;
};

export type NodeApiDiscoveryOptions = LocalNodeDiscoveryOptions;

export type DiscoveredNodeApiConnection = NodeApiConnection & {
  readonly status: LocalNodeStatusResult;
};

export type LocalNodeConnection = DiscoveredNodeApiConnection;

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

const statDescriptorPath = Effect.fn("LocalNodeDiscovery.statDescriptorPath")(
  function* (
    path: string,
  ): Effect.fn.Return<BigIntStats, LocalNodeTransportError> {
    return yield* Effect.tryPromise({
      catch: () =>
        makeTransportError(
          "discovery_invalid",
          "The Maia local connection descriptor changed while being read.",
        ),
      try: () => lstat(path, { bigint: true }),
    });
  },
);

const resolveDiscoveryLocation = Effect.fn(
  "LocalNodeDiscovery.resolveLocation",
)(function* (
  options: LocalNodeDiscoveryOptions,
): Effect.fn.Return<LocalNodeProfileLocation, LocalNodeTransportError> {
  return yield* Effect.try({
    catch: () =>
      makeTransportError(
        "discovery_invalid",
        "The Maia local profile could not be resolved.",
      ),
    try: () =>
      resolveCurrentLocalNodeProfileLocation({
        profile: options.profile ?? "default",
        ...(options.runtimeRootOverride === undefined
          ? {}
          : { runtimeRootOverride: options.runtimeRootOverride }),
      }),
  });
});

const transportErrorFromStatusFailure = (
  error: unknown,
): LocalNodeTransportError => {
  if (
    error instanceof MaiaClientError &&
    (error.code === "deadline_exceeded" ||
      error.code === "outcome_unknown" ||
      error.code === "saturated")
  ) {
    return makeTransportError(error.code, error.message);
  }
  return makeTransportError(
    "transport_failed",
    "The discovered Maia local node is unavailable.",
  );
};

const requestDiscoveredStatus = Effect.fn("LocalNodeDiscovery.requestStatus")(
  function* (
    client: LocalNodeClient,
  ): Effect.fn.Return<LocalNodeStatusResult, LocalNodeTransportError> {
    return yield* Effect.tryPromise({
      catch: transportErrorFromStatusFailure,
      try: (signal) =>
        client.status({
          messageId: `discovery_${randomUUID().replaceAll("-", "")}`,
          signal,
        }),
    });
  },
);

const validateDiscoveredIdentity = Effect.fn(
  "LocalNodeDiscovery.validateIdentity",
)(function* (
  descriptor: Pick<
    NodeApiConnectionDescriptor,
    "instanceId" | "pid" | "profile" | "startedAt"
  >,
  status: LocalNodeStatusResult,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    status.instanceId !== descriptor.instanceId ||
    status.lifecycle !== "ready" ||
    status.pid !== descriptor.pid ||
    status.profile !== descriptor.profile ||
    status.startedAt !== descriptor.startedAt
  ) {
    return yield* failTransport(
      "discovery_invalid",
      "The discovered Maia local node identity did not match.",
    );
  }
});

const withDiscoveryDeadline = <TConnection>(
  effect: Effect.Effect<TConnection, LocalNodeTransportError>,
) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE_MS,
      orElse: () =>
        Effect.fail(
          makeTransportError(
            "deadline_exceeded",
            "The Maia local discovery deadline expired.",
          ),
        ),
    }),
  );

const classifiedDiscoveryError = (error: unknown) =>
  error instanceof LocalNodeTransportError &&
  (error.reason === "deadline_exceeded" ||
    error.reason === "outcome_unknown" ||
    error.reason === "saturated")
    ? new MaiaClientError(error.reason, error.message, { cause: error })
    : undefined;

const decodeNodeApiDescriptor = Effect.fn("NodeApiDiscovery.decodeDescriptor")(
  function* (
    bytes: Buffer,
  ): Effect.fn.Return<NodeApiConnectionDescriptor, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: () =>
        makeTransportError(
          "discovery_invalid",
          "The Maia Node API connection descriptor is invalid.",
        ),
      try: () =>
        nodeApiConnectionDescriptorSchema.parse(
          JSON.parse(utf8Decoder.decode(bytes)) as unknown,
        ),
    }).pipe(Effect.ensuring(Effect.sync(() => bytes.fill(0))));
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

const readNodeApiDescriptor = Effect.fn("NodeApiDiscovery.readDescriptor")(
  function* (
    path: string,
  ): Effect.fn.Return<NodeApiConnectionDescriptor, LocalNodeTransportError> {
    yield* validatePrivateDirectory(dirname(path)).pipe(
      Effect.mapError(() =>
        makeTransportError(
          "discovery_invalid",
          "The Maia Node API connection directory is unsafe.",
        ),
      ),
    );
    const beforeOpen = yield* statDescriptorPath(path);
    yield* validateDescriptorMetadata(beforeOpen);
    return yield* Effect.acquireUseRelease(
      openDescriptor(path),
      (handle) => readNodeApiDescriptorHandle(path, handle),
      closeDescriptor,
    );
  },
);

const validateDiscoveredNodeApiDescriptor = Effect.fn(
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

const connectDiscoveredNodeApi = Effect.fn("NodeApiDiscovery.connect")(
  function* (
    options: NodeApiDiscoveryOptions,
  ): Effect.fn.Return<DiscoveredNodeApiConnection, LocalNodeTransportError> {
    const location = yield* resolveDiscoveryLocation(options);
    const descriptor = yield* readNodeApiDescriptor(
      location.connectionDescriptorPath,
    );
    yield* validateDiscoveredNodeApiDescriptor(descriptor, location);
    const token = yield* readCredential(descriptor.credentialPath);
    const client = createNodeApiClient({
      credential: token,
      endpoint: descriptor.endpoint,
    });
    const status = yield* requestDiscoveredStatus(client);
    yield* validateDiscoveredIdentity(descriptor, status);
    return { client, descriptor, status };
  },
);

export const connectNodeApi = async (
  options: NodeApiDiscoveryOptions = {},
): Promise<DiscoveredNodeApiConnection> => {
  try {
    return await Effect.runPromise(
      withDiscoveryDeadline(connectDiscoveredNodeApi(options)),
      options.signal === undefined ? undefined : { signal: options.signal },
    );
  } catch (error) {
    if (options.signal?.aborted === true) {
      throw new MaiaClientError(
        "cancelled",
        "The Maia Node API discovery was cancelled.",
        { cause: error },
      );
    }
    throw (
      classifiedDiscoveryError(error) ??
      new MaiaClientError(
        "transport_failure",
        "The Maia Node API could not be discovered.",
        { cause: error },
      )
    );
  }
};

export type AttachedLocalNodeOptions = LocalNodeDiscoveryOptions & {
  readonly messageId?: string;
};
export type AttachedCurrentContextOptions = AttachedLocalNodeOptions;

const acquireAttachedCredential = async (
  options: AttachedLocalNodeOptions,
): Promise<Uint8Array> => {
  try {
    return await Effect.runPromise(
      acquireInheritedAttachmentCredential(),
      options.signal === undefined ? undefined : { signal: options.signal },
    );
  } catch (error) {
    throw new MaiaClientError(
      options.signal?.aborted === true ? "cancelled" : "transport_failure",
      "The inherited Invocation attachment is invalid or unavailable.",
      { cause: error },
    );
  }
};

const attachedLocalNodeClient = (
  descriptor: NodeApiConnectionDescriptor,
  credential: Uint8Array,
): LocalNodeClient =>
  createNodeApiClient({
    credential: () =>
      Effect.runPromise(readCredential(descriptor.credentialPath)),
    endpoint: descriptor.endpoint,
    invocationAuthentication: {
      credential: encodeInvocationCredential(credential),
      scheme: "maia.invocation-attachment/v1",
    },
  });

const attachedRequestOptions = (
  prefix: string,
  options: AttachedLocalNodeOptions,
) => ({
  messageId:
    options.messageId ?? `${prefix}_${randomUUID().replaceAll("-", "")}`,
  ...(options.signal === undefined ? {} : { signal: options.signal }),
});

const withAttachedLocalNode = async <TValue>(
  options: AttachedLocalNodeOptions,
  operation: (client: LocalNodeClient) => Promise<TValue>,
): Promise<TValue> => {
  if (process.platform !== "darwin")
    throw new MaiaClientError(
      "transport_failure",
      "Inherited Invocation attachments are unsupported on this platform.",
    );
  const connection = await connectNodeApi(options);
  const credential = await acquireAttachedCredential(options);
  try {
    return await operation(
      attachedLocalNodeClient(connection.descriptor, credential),
    );
  } finally {
    credential.fill(0);
  }
};

export const showAttachedCurrentContext = (
  options: AttachedCurrentContextOptions = {},
): Promise<InvocationContextShowResult> =>
  withAttachedLocalNode(options, (client) =>
    client.showCurrentContext(
      {},
      attachedRequestOptions("context_attached", options),
    ),
  );

export const sendAttachedSessionMessage = (
  parameters: SessionMessageSendParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionMessageSendResult> =>
  withAttachedLocalNode(options, (client) =>
    client.sendSessionMessage(
      parameters,
      attachedRequestOptions("session_message", options),
    ),
  );

export const checkAttachedSessionInbox = (
  parameters: SessionInboxCheckParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionInboxCheckResult> =>
  withAttachedLocalNode(options, (client) =>
    client.checkSessionInbox(
      parameters,
      attachedRequestOptions("session_inbox_check", options),
    ),
  );

export const acknowledgeAttachedSessionDelivery = (
  parameters: SessionInboxAckParameters,
  options: AttachedLocalNodeOptions = {},
): Promise<SessionInboxAckResult> =>
  withAttachedLocalNode(options, (client) =>
    client.acknowledgeSessionDelivery(
      parameters,
      attachedRequestOptions("session_inbox_ack", options),
    ),
  );
