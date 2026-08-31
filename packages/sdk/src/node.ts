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
import { createConnection, type Socket } from "node:net";
import { dirname, isAbsolute } from "node:path";

import {
  type LocalNodeProfileLocation,
  resolveCurrentLocalNodeProfileLocation,
} from "@maiaos/local-ipc";
import {
  type InvocationContextShowResult,
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_MAX_FRAME_CHUNKS,
  LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES,
  LOCAL_NODE_TOKEN_LENGTH,
  localNodeAuthenticatedRequestSchema,
  type LocalNodeConnectionDescriptor,
  localNodeConnectionDescriptorSchema,
  type LocalNodeEndpoint,
  localNodeEndpointSchema,
  type LocalNodeRequestChannel,
  localNodeRequestEnvelopeSchema,
  localNodeResponseEnvelopeSchema,
  localNodeTokenSchema,
  MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES,
  MAX_LOCAL_NODE_FRAME_BYTES,
  type ProtocolRequestEnvelope,
  type SessionInboxAckParameters,
  type SessionInboxAckResult,
  type SessionInboxCheckParameters,
  type SessionInboxCheckResult,
  type SessionMessageSendParameters,
  type SessionMessageSendResult,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Semaphore from "effect/Semaphore";

import {
  createLocalNodeClient,
  type LocalNodeClient,
  type LocalNodeStatusResult,
  MaiaClientError,
  type MaiaTransport,
  type TransportRequestOptions,
} from "./index.js";
import {
  createLocalNodeTransportChannels,
  type LocalNodeTransportOptions,
} from "./local-transport-channels.js";

const INVOCATION_ATTACHMENT_CREDENTIAL_BYTES = 32;
const INVOCATION_ATTACHMENT_DESCRIPTOR = 3;
const INVOCATION_ATTACHMENT_READ_DEADLINE = "1 second";
const MAX_CREDENTIAL_PATH_BYTES = 4096;
const MAX_CREDENTIAL_FILE_BYTES = LOCAL_NODE_TOKEN_LENGTH + 1;
const NEWLINE_BYTE = 10;
const PRIVATE_MODE_MASK = 0o077;
const REQUEST_DEADLINE_MS = 5000;
const WINDOWS_PIPE_PATTERN = /^\\\\\.\\pipe\\maia-[a-f0-9]{16}(?:-control)?$/u;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

type LocalNodeTransportErrorReason =
  | "credential_invalid"
  | "deadline_exceeded"
  | "discovery_invalid"
  | "endpoint_invalid"
  | "frame_invalid"
  | "frame_too_large"
  | "outcome_unknown"
  | "request_invalid"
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

export type { LocalNodeTransportOptions } from "./local-transport-channels.js";

const parseTransportOptions = Effect.fn("LocalNodeTransport.parseOptions")(
  function* (
    options: LocalNodeTransportOptions,
  ): Effect.fn.Return<LocalNodeTransportOptions, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: () =>
        makeTransportError(
          "endpoint_invalid",
          "The Maia local transport options are invalid.",
        ),
      try: () => ({
        ...(options.controlEndpoint === undefined
          ? {}
          : {
              controlEndpoint: localNodeEndpointSchema.parse(
                options.controlEndpoint,
              ),
            }),
        credentialPath: options.credentialPath,
        endpoint: localNodeEndpointSchema.parse(options.endpoint),
      }),
    });
  },
);

const validateCredentialPath = Effect.fn(
  "LocalNodeTransport.validateCredentialPath",
)(function* (
  credentialPath: string,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    !isAbsolute(credentialPath) ||
    Buffer.byteLength(credentialPath, "utf8") > MAX_CREDENTIAL_PATH_BYTES
  ) {
    return yield* Effect.fail(
      makeTransportError(
        "credential_invalid",
        "The Maia local credential location is invalid.",
      ),
    );
  }
});

const validateEndpointShape = Effect.fn(
  "LocalNodeTransport.validateEndpointShape",
)(function* (
  endpoint: LocalNodeEndpoint,
): Effect.fn.Return<void, LocalNodeTransportError> {
  const { address, transport } = endpoint;
  if (transport === "unix") {
    if (
      process.platform === "win32" ||
      !isAbsolute(address) ||
      Buffer.byteLength(address, "utf8") > LOCAL_NODE_MAX_UNIX_SOCKET_PATH_BYTES
    ) {
      return yield* Effect.fail(
        makeTransportError(
          "endpoint_invalid",
          "The Maia local endpoint is invalid for this platform.",
        ),
      );
    }
    return;
  }
  if (process.platform !== "win32" || !WINDOWS_PIPE_PATTERN.test(address)) {
    return yield* Effect.fail(
      makeTransportError(
        "endpoint_invalid",
        "The Maia local endpoint is invalid for this platform.",
      ),
    );
  }
});

const validateTransportOptions = Effect.fn(
  "LocalNodeTransport.validateOptions",
)(function* (
  options: LocalNodeTransportOptions,
): Effect.fn.Return<LocalNodeTransportOptions, LocalNodeTransportError> {
  const validated = yield* parseTransportOptions(options);
  yield* validateCredentialPath(validated.credentialPath);
  yield* validateEndpointShape(validated.endpoint);
  if (validated.controlEndpoint !== undefined) {
    yield* validateEndpointShape(validated.controlEndpoint);
    if (
      validated.controlEndpoint.address === validated.endpoint.address ||
      validated.controlEndpoint.transport !== validated.endpoint.transport
    ) {
      return yield* Effect.fail(
        makeTransportError(
          "endpoint_invalid",
          "The Maia local control endpoint is not distinct and compatible.",
        ),
      );
    }
  }
  return validated;
});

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

const validateUnixEndpointMetadata = Effect.fn(
  "LocalNodeTransport.validateUnixEndpointMetadata",
)(function* (
  metadata: BigIntStats,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    !metadata.isSocket() ||
    metadata.isSymbolicLink() ||
    metadata.nlink !== 1n
  ) {
    return yield* failTransport(
      "endpoint_invalid",
      "The Maia local endpoint is unsafe.",
    );
  }
  if (!ownedByCurrentUser(metadata)) {
    return yield* failTransport(
      "endpoint_invalid",
      "The Maia local endpoint has an invalid owner.",
    );
  }
  if (!hasPrivateMode(metadata)) {
    return yield* failTransport(
      "endpoint_invalid",
      "The Maia local endpoint is not private.",
    );
  }
});

const validateUnixEndpoint = Effect.fn(
  "LocalNodeTransport.validateUnixEndpoint",
)(function* (
  endpoint: LocalNodeEndpoint,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (endpoint.transport !== "unix") return;
  yield* validatePrivateDirectory(dirname(endpoint.address));
  const metadata = yield* Effect.tryPromise({
    catch: () =>
      makeTransportError(
        "endpoint_invalid",
        "The Maia local endpoint is unavailable.",
      ),
    try: () => lstat(endpoint.address, { bigint: true }),
  });

  yield* validateUnixEndpointMetadata(metadata);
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

const invocationAttachmentMethods = new Set([
  "context.show",
  "session.inbox.ack",
  "session.inbox.check",
  "session.message.send",
]);

const authenticatedRequestValue = (
  envelope: ProtocolRequestEnvelope<unknown>,
  token: string,
  invocationCredential?: Uint8Array,
) => {
  const request = localNodeRequestEnvelopeSchema.parse(envelope);
  if (
    invocationCredential !== undefined &&
    !invocationAttachmentMethods.has(request.payload.method)
  )
    throw makeTransportError(
      "request_invalid",
      "Invocation attachment authentication is not allowed for this method.",
    );
  return localNodeAuthenticatedRequestSchema.parse({
    authentication: { scheme: "maia.local.bearer/v1", token },
    ...(invocationCredential === undefined
      ? {}
      : {
          invocationAuthentication: {
            credential: encodeInvocationCredential(invocationCredential),
            scheme: "maia.invocation-attachment/v1",
          },
        }),
    request,
  });
};

const encodeRequestBytes = (
  envelope: ProtocolRequestEnvelope<unknown>,
  token: string,
  invocationCredential?: Uint8Array,
): Buffer => {
  const request = authenticatedRequestValue(
    envelope,
    token,
    invocationCredential,
  );
  const payload = Buffer.from(JSON.stringify(request), "utf8");
  try {
    if (payload.byteLength > MAX_LOCAL_NODE_FRAME_BYTES) {
      throw makeTransportError(
        "frame_too_large",
        "The Maia local request exceeds the frame limit.",
      );
    }
    const frame = Buffer.allocUnsafe(
      LOCAL_NODE_FRAME_HEADER_BYTES + payload.byteLength,
    );
    frame.writeUInt32BE(payload.byteLength, 0);
    payload.copy(frame, LOCAL_NODE_FRAME_HEADER_BYTES);
    return frame;
  } finally {
    payload.fill(0);
  }
};

const encodeRequest = Effect.fn("LocalNodeTransport.encodeRequest")(function* (
  envelope: ProtocolRequestEnvelope<unknown>,
  token: string,
  invocationCredential?: Uint8Array,
): Effect.fn.Return<Buffer, LocalNodeTransportError> {
  return yield* Effect.try({
    catch: (error) =>
      error instanceof LocalNodeTransportError
        ? error
        : makeTransportError(
            "request_invalid",
            "The Maia local request is invalid.",
          ),
    try: () => encodeRequestBytes(envelope, token, invocationCredential),
  });
});

type FrameResume = (
  effect: Effect.Effect<unknown, LocalNodeTransportError>,
) => void;

type RequestDispatchState = {
  dispatched: boolean;
};

class LocalNodeResponseReader {
  readonly #header = Buffer.alloc(LOCAL_NODE_FRAME_HEADER_BYTES);
  #headerBytes = 0;
  #payload: Buffer | undefined;
  #payloadBytes = 0;
  #frameComplete = false;
  #finished = false;
  #chunkCount = 0;
  #totalBytes = 0;

  public constructor(
    private readonly socket: Socket,
    private readonly requestFrame: Buffer,
    private readonly completion: {
      readonly dispatchState: RequestDispatchState;
      readonly resume: FrameResume;
    },
  ) {}

  public register(): Effect.Effect<void> {
    this.socket.once("close", this.onClose);
    this.socket.once("connect", this.onConnect);
    this.socket.on("data", this.onData);
    this.socket.once("end", this.onEnd);
    this.socket.once("error", this.onError);
    return Effect.sync(() => {
      this.cleanup();
      this.socket.destroy();
    });
  }

  readonly onClose = (): void => {
    this.finishFailure(
      "transport_failed",
      "The Maia local connection closed before a response arrived.",
    );
  };

  readonly onConnect = (): void => {
    try {
      this.socket.setNoDelay(true);
      this.completion.dispatchState.dispatched = true;
      this.socket.write(this.requestFrame);
    } catch {
      this.finishFailure(
        "outcome_unknown",
        "The Maia local request outcome is unknown.",
      );
    }
  };

  readonly onData = (chunk: Buffer): void => {
    this.#chunkCount += 1;
    this.#totalBytes += chunk.byteLength;
    if (
      this.#chunkCount > LOCAL_NODE_MAX_FRAME_CHUNKS ||
      this.#totalBytes >
        MAX_LOCAL_NODE_FRAME_BYTES + LOCAL_NODE_FRAME_HEADER_BYTES
    ) {
      this.finishFailure(
        this.#totalBytes >
          MAX_LOCAL_NODE_FRAME_BYTES + LOCAL_NODE_FRAME_HEADER_BYTES
          ? "frame_too_large"
          : "frame_invalid",
        "The Maia local response exceeds its resource limits.",
      );
      return;
    }
    this.consume(chunk);
  };

  readonly onEnd = (): void => {
    if (!this.#frameComplete || this.#payload === undefined) {
      this.finishFailure(
        "frame_invalid",
        "The Maia local response frame is incomplete.",
      );
      return;
    }
    try {
      const json = utf8Decoder.decode(this.#payload);
      const value = localNodeResponseEnvelopeSchema.parse(
        JSON.parse(json) as unknown,
      );
      this.finish(Effect.succeed(value));
    } catch {
      this.finishFailure(
        "frame_invalid",
        "The Maia local response frame is invalid.",
      );
    }
  };

  readonly onError = (): void => {
    this.finishFailure("transport_failed", "The Maia local connection failed.");
  };

  private cleanup(): void {
    this.socket.off("close", this.onClose);
    this.socket.off("connect", this.onConnect);
    this.socket.off("data", this.onData);
    this.socket.off("end", this.onEnd);
    this.socket.off("error", this.onError);
  }

  private consume(chunk: Buffer): void {
    if (this.#frameComplete) {
      this.finishFailure(
        "frame_invalid",
        "The Maia local connection returned trailing frame data.",
      );
      return;
    }
    const offset = this.consumeHeader(chunk);
    if (offset !== undefined) this.consumePayload(chunk, offset);
  }

  private consumeHeader(chunk: Buffer): number | undefined {
    if (this.#headerBytes >= this.#header.byteLength) return 0;
    const bytes = Math.min(
      this.#header.byteLength - this.#headerBytes,
      chunk.byteLength,
    );
    chunk.copy(this.#header, this.#headerBytes, 0, bytes);
    this.#headerBytes += bytes;
    if (this.#headerBytes < this.#header.byteLength) return;
    const payloadLength = this.#header.readUInt32BE(0);
    if (payloadLength > MAX_LOCAL_NODE_FRAME_BYTES) {
      this.finishFailure(
        "frame_too_large",
        "The Maia local response exceeds the frame limit.",
      );
      return;
    }
    this.#payload = Buffer.alloc(payloadLength);
    return bytes;
  }

  private consumePayload(chunk: Buffer, offset: number): void {
    const payload = this.#payload;
    if (payload === undefined) return;
    const available = chunk.byteLength - offset;
    const bytes = Math.min(payload.byteLength - this.#payloadBytes, available);
    chunk.copy(payload, this.#payloadBytes, offset, offset + bytes);
    this.#payloadBytes += bytes;
    const consumed = offset + bytes;
    if (this.#payloadBytes !== payload.byteLength) return;
    if (consumed !== chunk.byteLength) {
      this.finishFailure(
        "frame_invalid",
        "The Maia local connection returned trailing frame data.",
      );
      return;
    }
    this.#frameComplete = true;
  }

  private finish(
    effect: Effect.Effect<unknown, LocalNodeTransportError>,
  ): void {
    if (this.#finished) return;
    this.#finished = true;
    this.cleanup();
    this.socket.destroy();
    this.completion.resume(effect);
  }

  private finishFailure(
    reason: LocalNodeTransportErrorReason,
    message: string,
  ): void {
    this.finish(Effect.fail(makeTransportError(reason, message)));
  }
}

const exchange = Effect.fn("LocalNodeTransport.exchange")(function* (
  endpoint: LocalNodeEndpoint,
  requestFrame: Buffer,
  dispatchState: RequestDispatchState,
): Effect.fn.Return<unknown, LocalNodeTransportError> {
  return yield* Effect.callback<unknown, LocalNodeTransportError>((resume) => {
    try {
      const socket = createConnection(endpoint.address);
      return new LocalNodeResponseReader(socket, requestFrame, {
        dispatchState,
        resume,
      }).register();
    } catch {
      resume(
        Effect.fail(
          makeTransportError(
            "transport_failed",
            "The Maia local connection could not be created.",
          ),
        ),
      );
    }
  });
});

type ExecuteRequestInput = {
  readonly channel: LocalNodeRequestChannel;
  readonly dispatchState: RequestDispatchState;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly invocationCredential?: Uint8Array;
  readonly options: LocalNodeTransportOptions;
};

const executeRequest = Effect.fn("LocalNodeTransport.request")(function* (
  input: ExecuteRequestInput,
): Effect.fn.Return<unknown, LocalNodeTransportError> {
  const validated = yield* validateTransportOptions(input.options);
  const endpoint =
    input.channel === "control" && validated.controlEndpoint !== undefined
      ? validated.controlEndpoint
      : validated.endpoint;
  yield* Effect.annotateCurrentSpan("lane", input.channel);
  yield* validateUnixEndpoint(endpoint);
  const token = yield* readCredential(validated.credentialPath);
  const requestFrame = yield* encodeRequest(
    input.envelope,
    token,
    input.invocationCredential,
  );
  return yield* exchange(endpoint, requestFrame, input.dispatchState).pipe(
    Effect.mapError((error) =>
      input.dispatchState.dispatched
        ? makeTransportError(
            "outcome_unknown",
            "The Maia local request outcome is unknown.",
          )
        : error,
    ),
    Effect.ensuring(Effect.sync(() => requestFrame.fill(0))),
  );
});

const withRequestDeadline = <TValue, TError>(
  effect: Effect.Effect<TValue, TError>,
  dispatchState: RequestDispatchState,
) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: REQUEST_DEADLINE_MS,
      orElse: () =>
        Effect.fail(
          dispatchState.dispatched
            ? makeTransportError(
                "outcome_unknown",
                "The Maia local request outcome is unknown.",
              )
            : makeTransportError(
                "deadline_exceeded",
                "The Maia local request deadline expired before dispatch.",
              ),
        ),
    }),
  );

type AdmitRequestInput = {
  readonly channel: LocalNodeRequestChannel;
  readonly concurrency: Semaphore.Semaphore;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly invocationCredential?: Uint8Array;
  readonly options: LocalNodeTransportOptions;
};

const admitRequest = Effect.fn("LocalNodeTransport.admitRequest")(function* (
  input: AdmitRequestInput,
): Effect.fn.Return<unknown, LocalNodeTransportError> {
  const dispatchState: RequestDispatchState = { dispatched: false };
  const admitted = yield* input.concurrency.withPermitsIfAvailable(1)(
    withRequestDeadline(
      executeRequest({ ...input, dispatchState }),
      dispatchState,
    ),
  );
  if (Option.isSome(admitted)) return admitted.value;
  return yield* Effect.fail(
    makeTransportError(
      "saturated",
      "The Maia local transport reached its concurrency limit.",
    ),
  );
});

type RunLocalNodeRequestInput = {
  readonly channel: LocalNodeRequestChannel;
  readonly concurrency: Semaphore.Semaphore;
  readonly envelope: ProtocolRequestEnvelope<unknown>;
  readonly invocationCredential?: Uint8Array;
  readonly options: LocalNodeTransportOptions;
  readonly requestOptions?: TransportRequestOptions;
};

const toClientTransportError = (
  error: LocalNodeTransportError,
): MaiaClientError => {
  const code =
    error.reason === "deadline_exceeded" ||
    error.reason === "outcome_unknown" ||
    error.reason === "saturated"
      ? error.reason
      : "transport_failure";
  return new MaiaClientError(code, error.message, { cause: error });
};

const runLocalNodeRequest = (
  input: RunLocalNodeRequestInput,
): Promise<unknown> => {
  const signal = input.requestOptions?.signal;
  return Effect.runPromise(
    admitRequest(input),
    signal === undefined ? undefined : { signal },
  ).catch((error: unknown) => {
    if (error instanceof LocalNodeTransportError) {
      throw toClientTransportError(error);
    }
    throw error;
  });
};

const makeLocalNodeTransport = (
  options: LocalNodeTransportOptions,
  invocationCredential?: Uint8Array,
): MaiaTransport => {
  const selectChannel = createLocalNodeTransportChannels(options);
  return {
    request: (envelope, requestOptions) => {
      const lane = selectChannel(envelope);
      return runLocalNodeRequest({
        channel: lane.channel,
        concurrency: lane.concurrency,
        envelope,
        ...(invocationCredential === undefined ? {} : { invocationCredential }),
        options,
        requestOptions,
      });
    },
  };
};

export const createLocalNodeTransport = (
  options: LocalNodeTransportOptions,
): MaiaTransport => makeLocalNodeTransport(options);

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

export type LocalNodeConnection = {
  readonly client: LocalNodeClient;
  readonly descriptor: LocalNodeConnectionDescriptor;
  readonly status: LocalNodeStatusResult;
};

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
    metadata.size > BigInt(MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES)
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
    const bytes = Buffer.alloc(MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES + 1);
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
    if (offset === 0 || offset > MAX_LOCAL_NODE_CONNECTION_DESCRIPTOR_BYTES) {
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

const decodeDescriptor = Effect.fn("LocalNodeDiscovery.decodeDescriptor")(
  function* (
    bytes: Buffer,
  ): Effect.fn.Return<LocalNodeConnectionDescriptor, LocalNodeTransportError> {
    return yield* Effect.try({
      catch: () =>
        makeTransportError(
          "discovery_invalid",
          "The Maia local connection descriptor is invalid.",
        ),
      try: () =>
        localNodeConnectionDescriptorSchema.parse(
          JSON.parse(utf8Decoder.decode(bytes)) as unknown,
        ),
    }).pipe(Effect.ensuring(Effect.sync(() => bytes.fill(0))));
  },
);

const readDescriptorHandle = Effect.fn(
  "LocalNodeDiscovery.readDescriptorHandle",
)(function* (
  path: string,
  handle: FileHandle,
): Effect.fn.Return<LocalNodeConnectionDescriptor, LocalNodeTransportError> {
  const before = yield* statDescriptorHandle(handle);
  yield* validateDescriptorMetadata(before);
  const bytes = yield* readDescriptorBytes(handle);
  const after = yield* statDescriptorHandle(handle);
  yield* validateDescriptorMetadata(after);
  const current = yield* statDescriptorPath(path);
  yield* validateDescriptorMetadata(current);
  if (!sameFileSnapshot(before, after) || !sameFileSnapshot(after, current)) {
    bytes.fill(0);
    return yield* failTransport(
      "discovery_invalid",
      "The Maia local connection descriptor changed while being read.",
    );
  }
  return yield* decodeDescriptor(bytes);
});

const readDescriptor = Effect.fn("LocalNodeDiscovery.readDescriptor")(
  function* (
    path: string,
  ): Effect.fn.Return<LocalNodeConnectionDescriptor, LocalNodeTransportError> {
    yield* validatePrivateDirectory(dirname(path)).pipe(
      Effect.mapError(() =>
        makeTransportError(
          "discovery_invalid",
          "The Maia local connection directory is unsafe.",
        ),
      ),
    );
    const beforeOpen = yield* statDescriptorPath(path);
    yield* validateDescriptorMetadata(beforeOpen);
    return yield* Effect.acquireUseRelease(
      openDescriptor(path),
      (handle) => readDescriptorHandle(path, handle),
      closeDescriptor,
    );
  },
);

const validateDiscoveredDescriptor = Effect.fn(
  "LocalNodeDiscovery.validateDescriptor",
)(function* (
  descriptor: LocalNodeConnectionDescriptor,
  expected: ReturnType<typeof resolveCurrentLocalNodeProfileLocation>,
): Effect.fn.Return<void, LocalNodeTransportError> {
  if (
    descriptor.profile !== expected.profile ||
    descriptor.credentialPath !== expected.credentialPath ||
    descriptor.endpoint.address !== expected.endpointAddress ||
    descriptor.endpoint.transport !== expected.transport ||
    ("controlEndpoint" in descriptor &&
      (descriptor.controlEndpoint.address !== expected.controlEndpointAddress ||
        descriptor.controlEndpoint.transport !== expected.transport))
  ) {
    return yield* failTransport(
      "discovery_invalid",
      "The Maia local connection descriptor does not match its profile.",
    );
  }
});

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

const discoveredTransportOptions = (
  descriptor: LocalNodeConnectionDescriptor,
): LocalNodeTransportOptions => ({
  ...("controlEndpoint" in descriptor
    ? { controlEndpoint: descriptor.controlEndpoint }
    : {}),
  credentialPath: descriptor.credentialPath,
  endpoint: descriptor.endpoint,
});

const createDiscoveredClient = (
  descriptor: LocalNodeConnectionDescriptor,
): LocalNodeClient =>
  createLocalNodeClient(
    createLocalNodeTransport(discoveredTransportOptions(descriptor)),
  );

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
  descriptor: LocalNodeConnectionDescriptor,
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

const connectDiscoveredNode = Effect.fn("LocalNodeDiscovery.connect")(
  function* (
    options: LocalNodeDiscoveryOptions,
  ): Effect.fn.Return<LocalNodeConnection, LocalNodeTransportError> {
    const location = yield* resolveDiscoveryLocation(options);
    const descriptor = yield* readDescriptor(location.connectionDescriptorPath);
    yield* validateDiscoveredDescriptor(descriptor, location);
    const client = createDiscoveredClient(descriptor);
    const status = yield* requestDiscoveredStatus(client);
    yield* validateDiscoveredIdentity(descriptor, status);
    return { client, descriptor, status };
  },
);

const withDiscoveryDeadline = (
  effect: Effect.Effect<LocalNodeConnection, LocalNodeTransportError>,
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
    ? toClientTransportError(error)
    : undefined;

export const connectLocalNode = async (
  options: LocalNodeDiscoveryOptions = {},
): Promise<LocalNodeConnection> => {
  try {
    return await Effect.runPromise(
      withDiscoveryDeadline(connectDiscoveredNode(options)),
      options.signal === undefined ? undefined : { signal: options.signal },
    );
  } catch (error) {
    if (options.signal?.aborted === true) {
      throw new MaiaClientError(
        "cancelled",
        "The Maia local node discovery was cancelled.",
        { cause: error },
      );
    }
    throw (
      classifiedDiscoveryError(error) ??
      new MaiaClientError(
        "transport_failure",
        "The Maia local node could not be discovered.",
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
  descriptor: LocalNodeConnectionDescriptor,
  credential: Uint8Array,
): LocalNodeClient =>
  createLocalNodeClient(
    makeLocalNodeTransport(discoveredTransportOptions(descriptor), credential),
  );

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
  const connection = await connectLocalNode(options);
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
