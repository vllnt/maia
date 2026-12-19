import {
  type BigIntStats,
  close as closeFileDescriptor,
  constants,
  fstat as inspectFileDescriptor,
  read as readFileDescriptor,
  type Stats,
} from "node:fs";
import { type FileHandle, lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";

import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import {
  type InvocationContextShowResult,
  LOCAL_NODE_TOKEN_LENGTH,
  type LocalNodeStatusResult,
  localNodeTokenSchema,
  MAX_NODE_API_CONNECTION_DESCRIPTOR_BYTES,
  type NodeApiConnectionDescriptor,
  nodeApiConnectionDescriptorSchema,
  nodeApiEndpointSchema,
  type SessionInboxAckParameters,
  type SessionInboxAckResult,
  type SessionInboxCheckParameters,
  type SessionInboxCheckResult,
  type SessionMessageSendParameters,
  type SessionMessageSendResult,
} from "@maiaos/protocol";
import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "@maiaos/protocol/invocation-context-candidate";
import {
  currentLocalNodeStateRoot,
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/protocol/node-profile";
import * as Config from "effect/Config";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type { LocalNodeEffectClient } from "../client/effect.js";
import { DEFAULT_PROFILE, readProfileConfig } from "../config/index.js";
import { MaiaClientError } from "../request/index.js";

import { createNodeApiEffectClient } from "./http.js";
import type { NodeApiDiscoveryOptions } from "./local-node.js";

const INVOCATION_ATTACHMENT_DESCRIPTOR = 3;
const INVOCATION_ATTACHMENT_READ_DEADLINE = "1 second";
const MAX_CREDENTIAL_FILE_BYTES = LOCAL_NODE_TOKEN_LENGTH + 1;
const NEWLINE_BYTE = 10;
const PRIVATE_MODE_MASK = 0o077;
const REQUEST_DEADLINE_MS = 5000;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });
const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Unknown),
);

type LocalNodeTransportErrorReason =
  | "credential_invalid"
  | "deadline_exceeded"
  | "discovery_invalid"
  | "endpoint_invalid"
  | "node_refused"
  | "outcome_unknown"
  | "profile_invalid"
  | "saturated"
  | "transport_failed";

/** The reasons that keep their own code on the public error. */
type ClassifiedReason = "deadline_exceeded" | "outcome_unknown" | "saturated";

const isClassifiedReason = (
  reason: LocalNodeTransportErrorReason,
): reason is ClassifiedReason =>
  reason === "deadline_exceeded" ||
  reason === "outcome_unknown" ||
  reason === "saturated";

/**
 * Why a discovery failed, and one sentence that names no path and no
 * credential. `discoveryFailureOf` reads it from the public error.
 */
export type NodeDiscoveryFailure = {
  /**
   * No Node can ever create the folder it writes its descriptor in: a part
   * of its path is a file. No start fixes it; the runtime root does.
   */
  readonly folderUnusable?: true;
  readonly message: string;
  readonly reason: Exclude<LocalNodeTransportErrorReason, ClassifiedReason>;
};

class LocalNodeTransportError extends Data.TaggedError(
  "LocalNodeTransportError",
)<{
  readonly cause?: unknown;
  /** A part of the folder's path is a file, so no Node can create it. */
  readonly folderUnusable?: true;
  readonly message: string;
  /** No Node started for the profile: nothing it writes on start is there. */
  readonly nodeAbsent?: true;
  readonly reason: LocalNodeTransportErrorReason;
}> {}

const makeTransportError = (
  reason: LocalNodeTransportErrorReason,
  message: string,
  cause?: unknown,
): LocalNodeTransportError =>
  new LocalNodeTransportError({
    ...(cause === undefined ? {} : { cause }),
    message,
    reason,
  });

const failTransport = (
  reason: LocalNodeTransportErrorReason,
  message: string,
): Effect.Effect<never, LocalNodeTransportError> =>
  Effect.fail(makeTransportError(reason, message));

const isMissing = (error: unknown): boolean =>
  Predicate.hasProperty(error, "code") && error.code === "ENOENT";

/** A Node creates its folder and its descriptor on start: without one, none runs. */
const nodeAbsent = (): LocalNodeTransportError =>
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

const ownedByCurrentUser = (metadata: BigIntStats): boolean =>
  typeof process.getuid !== "function" ||
  metadata.uid === BigInt(process.getuid());

const hasPrivateMode = (metadata: BigIntStats): boolean =>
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

const validatePrivateDirectory = Effect.fn(
  "LocalNodeTransport.validatePrivateDirectory",
)(function* (path: string): Effect.fn.Return<void, LocalNodeTransportError> {
  const metadata = yield* Effect.tryPromise({
    catch: directoryReadError,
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

/** What the local credential read reports for each step of its no-follow read. */
const CREDENTIAL_READ_FAILURES = {
  changed: "The Maia local credential changed while being read.",
  close: "The Maia local credential could not be closed.",
  open: "The Maia local credential is unavailable.",
  read: "The Maia local credential could not be read.",
  stat: "The Maia local credential metadata is unavailable.",
  unsafe: "The Maia local credential is unsafe.",
} as const satisfies Record<NoFollowReadStep, string>;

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
    return yield* readFileNoFollow({
      check: validateCredentialMetadata,
      decode: decodeCredential,
      fail: (step) =>
        makeTransportError(
          "credential_invalid",
          CREDENTIAL_READ_FAILURES[step],
        ),
      maxBytes: MAX_CREDENTIAL_FILE_BYTES,
      path: credentialPath,
    });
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

const profileLocation = (
  profile: string | undefined,
  runtimeRoot?: string,
): Effect.Effect<LocalNodeProfileLocation, LocalNodeTransportError> =>
  Effect.try({
    catch: () =>
      makeTransportError(
        "profile_invalid",
        "The Maia local profile could not be resolved.",
      ),
    try: () =>
      resolveCurrentLocalNodeProfileLocation({
        profile: profile ?? DEFAULT_PROFILE,
        ...(runtimeRoot === undefined
          ? {}
          : { runtimeRootOverride: runtimeRoot }),
      }),
  });

/**
 * The folder that holds the profile's Node files, decided once: an explicit
 * root, else `runtime.root` of the profile's `config.toml`, else none, the
 * platform folders. An invalid profile name fails before discovery reads its
 * `config.toml`; a `config.toml` that discovery cannot read or decode fails
 * here, before discovery reads any Node file or asks any Node.
 */
const resolveRuntimeRoot = (
  options: NodeApiDiscoveryOptions,
): Effect.Effect<string | undefined, LocalNodeTransportError> =>
  options.runtimeRootOverride === undefined
    ? profileLocation(options.profile).pipe(
        Effect.andThen(
          readProfileConfig(options.profile ?? DEFAULT_PROFILE).pipe(
            Effect.map(({ config }) => config.runtime.root),
            Effect.provide(NodeFileSystem.layer),
            Effect.mapError((cause) =>
              makeTransportError(
                "profile_invalid",
                "The Maia profile's config.toml could not be read.",
                cause,
              ),
            ),
          ),
        ),
      )
    : Effect.succeed(options.runtimeRootOverride);

const resolveDiscoveryLocation = Effect.fn(
  "LocalNodeDiscovery.resolveLocation",
)(function* (
  options: NodeApiDiscoveryOptions,
): Effect.fn.Return<LocalNodeProfileLocation, LocalNodeTransportError> {
  const runtimeRoot = yield* resolveRuntimeRoot(options);
  return yield* profileLocation(options.profile, runtimeRoot);
});

/** Where this machine's Node keeps a profile's files: `runtime.root` keeps them all in `runtime`. */
export type LocalNodeFolders = {
  /** The socket, descriptor and token discovery reads. */
  readonly runtime: string;
  /** The database. */
  readonly state: string;
};

/**
 * The folders of the profile's Node, so a person sees where the CLI looks
 * for it; none when the profile or root is invalid.
 */
export const localNodeFolders = (
  options: NodeApiEffectDiscoveryOptions,
): Effect.Effect<LocalNodeFolders | undefined> =>
  Effect.gen(function* () {
    const runtimeRoot = yield* resolveRuntimeRoot(options);
    const location = yield* profileLocation(options.profile, runtimeRoot);
    const xdgState = yield* Config.option(Config.String("XDG_STATE_HOME"));
    const stateRoot = currentLocalNodeStateRoot(
      Option.getOrUndefined(xdgState),
    );
    return {
      runtime: location.runtimeDirectory,
      state:
        runtimeRoot === undefined
          ? join(stateRoot, location.profileHash)
          : location.runtimeDirectory,
    };
  }).pipe(Effect.orElseSucceed(() => void 0));

/** A refusal at the connection limit, correlated or not: the Node never ran the request. */
const isAdmissionSaturation = (error: MaiaClientError): boolean =>
  error.code === "saturated" ||
  (error.code === "remote_error" &&
    error.remoteError?.code === "saturated" &&
    error.remoteError.saturation === "admission");

/**
 * A Node that answered the status request with an error. One that rejects the
 * credential proved no identity, so the sentence names no profile's Node.
 */
const refusalFromStatusFailure = (
  error: MaiaClientError,
): LocalNodeTransportError | undefined => {
  if (error.remoteError === undefined) return undefined;
  return error.remoteError.code === "authentication_failed"
    ? makeTransportError(
        "credential_invalid",
        "The Maia Node rejected this profile's local credential.",
      )
    : makeTransportError(
        "node_refused",
        "The Maia Node for this profile refused the status request.",
      );
};

const unavailableNode = (): LocalNodeTransportError =>
  makeTransportError(
    "transport_failed",
    "The discovered Maia local node is unavailable.",
  );

const transportErrorFromStatusFailure = (
  error: unknown,
): LocalNodeTransportError => {
  if (!(error instanceof MaiaClientError)) return unavailableNode();
  if (isAdmissionSaturation(error))
    return makeTransportError("saturated", error.message, error);
  if (error.code === "deadline_exceeded" || error.code === "outcome_unknown")
    return makeTransportError(error.code, error.message);
  return refusalFromStatusFailure(error) ?? unavailableNode();
};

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

const withDiscoveryDeadline = <TConnection, TServices>(
  effect: Effect.Effect<TConnection, LocalNodeTransportError, TServices>,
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
  error instanceof LocalNodeTransportError && isClassifiedReason(error.reason)
    ? new MaiaClientError(error.reason, error.message, { cause: error })
    : undefined;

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

const readNodeApiDescriptor = Effect.fn("NodeApiDiscovery.readDescriptor")(
  function* (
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

/** The descriptor, with the endpoint the caller named when it names one; no request has gone out yet. */
const withRequestedOrigin = (
  descriptor: NodeApiConnectionDescriptor,
  origin: string | undefined,
): Effect.Effect<NodeApiConnectionDescriptor, LocalNodeTransportError> =>
  origin === undefined
    ? Effect.succeed(descriptor)
    : Effect.try({
        catch: () =>
          makeTransportError(
            "endpoint_invalid",
            "The requested Maia Node origin is invalid.",
          ),
        try: () => ({
          ...descriptor,
          endpoint: nodeApiEndpointSchema.parse({
            ...descriptor.endpoint,
            origin,
          }),
        }),
      });

const readDiscoveredNodeApi = Effect.fn("NodeApiDiscovery.read")(function* (
  options: NodeApiDiscoveryOptions,
) {
  const location = yield* resolveDiscoveryLocation(options);
  const descriptor = yield* readNodeApiDescriptor(
    location.connectionDescriptorPath,
  );
  yield* validateDiscoveredNodeApiDescriptor(descriptor, location);
  const token = yield* readCredential(descriptor.credentialPath);
  return {
    descriptor: yield* withRequestedOrigin(descriptor, options.origin),
    token,
  };
});

/** A client of the discovered endpoint and the status request that proves its identity. */
export type DiscoveredNodeApiClient<TClient> = {
  readonly client: TClient;
  readonly status: (
    messageId: string,
  ) => Effect.Effect<LocalNodeStatusResult, unknown>;
};

/** A message identifier from the SecureRandom service: `<prefix>_` and 32 hexadecimal digits. */
export const newMessageId = (
  prefix: string,
): Effect.Effect<string, never, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    const crypto = yield* SecureRandom.SecureRandom;
    const uuid = yield* Effect.orDie(crypto.uuidV4());
    return `${prefix}_${uuid.replaceAll("-", "")}`;
  });

/**
 * Discovers the profile's descriptor and credential, opens a client and
 * proves the Node's identity with an authenticated `node.status`.
 */
export const connectDiscoveredNodeApi = <TClient>(
  options: NodeApiDiscoveryOptions,
  open: (
    descriptor: NodeApiConnectionDescriptor,
    token: string,
  ) => DiscoveredNodeApiClient<TClient>,
) =>
  withDiscoveryDeadline(
    Effect.gen(function* () {
      const { descriptor, token } = yield* readDiscoveredNodeApi(options);
      const opened = open(descriptor, token);
      const messageId = yield* newMessageId("discovery");
      const status = yield* opened
        .status(messageId)
        .pipe(Effect.mapError(transportErrorFromStatusFailure));
      yield* validateDiscoveredIdentity(descriptor, status);
      return { client: opened.client, descriptor, status };
    }),
  );

/**
 * The public error of a failed discovery, naming the step that failed (its
 * sentence carries no path); deadline, unknown outcome and saturation keep
 * their codes.
 */
export const discoveryFailure = (error: unknown): MaiaClientError =>
  classifiedDiscoveryError(error) ??
  new MaiaClientError(
    "transport_failure",
    error instanceof LocalNodeTransportError
      ? `The Maia Node API could not be discovered: ${error.message}`
      : "The Maia Node API could not be discovered.",
    { cause: error },
  );

/** The reason and the sentence of a failed discovery; `undefined` for any other error. */
export const discoveryFailureOf = (
  error: unknown,
): NodeDiscoveryFailure | undefined => {
  const cause =
    error instanceof MaiaClientError && error.code === "transport_failure"
      ? error.cause
      : undefined;
  return cause instanceof LocalNodeTransportError &&
    !isClassifiedReason(cause.reason)
    ? {
        ...(cause.folderUnusable === true ? { folderUnusable: true } : {}),
        message: cause.message,
        reason: cause.reason,
      }
    : undefined;
};

/** A discovered Node API connection whose client operations are Effect values. */
export type DiscoveredNodeApiEffectConnection = {
  readonly client: LocalNodeEffectClient;
  readonly descriptor: NodeApiConnectionDescriptor;
  readonly status: LocalNodeStatusResult;
};

/** Discovery options for an Effect program, which cancels by interruption. */
export type NodeApiEffectDiscoveryOptions = Omit<
  NodeApiDiscoveryOptions,
  "signal"
>;

/** Connects to the profile's Node; interruption aborts discovery and its status request. */
export const connectNodeApiEffect = (
  options: NodeApiEffectDiscoveryOptions = {},
): Effect.Effect<
  DiscoveredNodeApiEffectConnection,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  connectDiscoveredNodeApi(options, (descriptor, token) => {
    const client = createNodeApiEffectClient({
      credential: token,
      endpoint: descriptor.endpoint,
      ...(options.principal === undefined
        ? {}
        : { principal: options.principal }),
    });
    return { client, status: (messageId) => client.status({ messageId }) };
  }).pipe(Effect.mapError(discoveryFailure));

/** Reads the credential the Node passed on the inherited attachment channel. */
export const acquireAttachedCredential = (): Effect.Effect<
  Uint8Array,
  unknown
> => acquireInheritedAttachmentCredential();

const attachedCredentialFailure = (error: unknown): MaiaClientError =>
  new MaiaClientError(
    "transport_failure",
    "The inherited Invocation attachment is invalid or unavailable.",
    { cause: error },
  );

/** The invocation-attachment header and a credential read per request. */
export const attachedTransportOptions = <TCredential>(
  descriptor: NodeApiConnectionDescriptor,
  credential: Uint8Array,
  readToken: (read: Effect.Effect<string, unknown>) => TCredential,
) => ({
  credential: readToken(readCredential(descriptor.credentialPath)),
  endpoint: descriptor.endpoint,
  invocationAuthentication: {
    credential: encodeInvocationCredential(credential),
    scheme: "maia.invocation-attachment/v1" as const,
  },
});

/** Attached operations need the inherited descriptor, which the Node passes on Darwin. */
export const requireAttachmentPlatform = (): Effect.Effect<
  void,
  MaiaClientError
> =>
  process.platform === "darwin"
    ? Effect.void
    : Effect.fail(
        new MaiaClientError(
          "transport_failure",
          "Inherited Invocation attachments are unsupported on this platform.",
        ),
      );

/** Options of an attached operation for an Effect program. */
export type AttachedLocalNodeEffectOptions = NodeApiEffectDiscoveryOptions & {
  readonly messageId?: string;
};

const attachedMessageId = (
  prefix: string,
  options: AttachedLocalNodeEffectOptions,
) =>
  options.messageId === undefined
    ? newMessageId(prefix)
    : Effect.succeed(options.messageId);

const withAttachedLocalNodeEffect = <TValue>(
  options: AttachedLocalNodeEffectOptions,
  operation: (
    client: LocalNodeEffectClient,
  ) => Effect.Effect<TValue, MaiaClientError, SecureRandom.SecureRandom>,
): Effect.Effect<TValue, MaiaClientError, SecureRandom.SecureRandom> =>
  Effect.gen(function* () {
    yield* requireAttachmentPlatform();
    const connection = yield* connectNodeApiEffect(options);
    const credential = yield* acquireAttachedCredential().pipe(
      Effect.mapError(attachedCredentialFailure),
    );
    const client = createNodeApiEffectClient(
      attachedTransportOptions(
        connection.descriptor,
        credential,
        (read) => read,
      ),
    );
    return yield* operation(client).pipe(
      Effect.ensuring(Effect.sync(() => credential.fill(0))),
    );
  });

export const showAttachedCurrentContextEffect = (
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  InvocationContextShowResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("context_attached", options).pipe(
      Effect.flatMap((messageId) =>
        client.showCurrentContext({}, { messageId }),
      ),
    ),
  );

export const sendAttachedSessionMessageEffect = (
  parameters: SessionMessageSendParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionMessageSendResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_message", options).pipe(
      Effect.flatMap((messageId) =>
        client.sendSessionMessage(parameters, { messageId }),
      ),
    ),
  );

export const checkAttachedSessionInboxEffect = (
  parameters: SessionInboxCheckParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionInboxCheckResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_inbox_check", options).pipe(
      Effect.flatMap((messageId) =>
        client.checkSessionInbox(parameters, { messageId }),
      ),
    ),
  );

export const acknowledgeAttachedSessionDeliveryEffect = (
  parameters: SessionInboxAckParameters,
  options: AttachedLocalNodeEffectOptions = {},
): Effect.Effect<
  SessionInboxAckResult,
  MaiaClientError,
  SecureRandom.SecureRandom
> =>
  withAttachedLocalNodeEffect(options, (client) =>
    attachedMessageId("session_inbox_ack", options).pipe(
      Effect.flatMap((messageId) =>
        client.acknowledgeSessionDelivery(parameters, { messageId }),
      ),
    ),
  );
