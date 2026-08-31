import { randomUUID, timingSafeEqual } from "node:crypto";
import { chmod, lstat, unlink, writeFile } from "node:fs/promises";
import { createConnection, type Server, type Socket } from "node:net";
import { join } from "node:path";

import {
  LOCAL_NODE_FRAME_HEADER_BYTES,
  LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS,
  LOCAL_NODE_MAX_FRAME_CHUNKS,
  type LocalNodeAuthenticatedRequest,
  localNodeAuthenticatedRequestSchema,
  type LocalNodeRequestPayload,
  type LocalNodeResponseEnvelope,
  localNodeResponseEnvelopeSchema,
  type LocalNodeStatusResult,
  type LocalNodeSuccessResult,
  MAIA_PROTOCOL_VERSION,
  MAX_LOCAL_NODE_FRAME_BYTES,
} from "@maiaos/protocol";
import {
  Context,
  Deferred,
  Effect,
  FiberSet,
  Layer,
  Option,
  type Scope,
  Semaphore,
} from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "./errors.js";
import { decodeSingleFrame, encodeFrame } from "./framing.js";
import {
  acceptsLocalServerRequest,
  type LocalServerChannel,
  type LocalServerChannelDefinition,
  localServerChannelDefinitions,
} from "./local-server-channels.js";
import { acquireLocalServerListener } from "./local-server-listener.js";
import {
  recordRejectedRequest,
  recordResponseTransportLoss,
} from "./observability.js";
import type { ResolvedProfilePaths } from "./profile-paths.js";

const FORCED_CLEANUP_TIMEOUT = "2 seconds";
const ENDPOINT_PROBE_TIMEOUT = "250 millis";
const READINESS_PROBE_TIMEOUT = "1 second";
const RESPONSE_WRITE_ADMISSION_TIMEOUT_MILLISECONDS = 1000;
// Graceful drain must contain the admitted read and response-write budgets,
// plus bounded scheduler slack, before Maia escalates to forced cleanup.
const GRACEFUL_DRAIN_TIMEOUT_MILLISECONDS =
  LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS +
  RESPONSE_WRITE_ADMISSION_TIMEOUT_MILLISECONDS +
  500;
const ORDINARY_REQUEST_LIMIT = 6;
const incompleteFrameTimeout =
  process.env.MAIA_NODE_TEST_MODE === "1" &&
  process.env.MAIA_NODE_TEST_EXTENDED_FRAME_DEADLINE === "1"
    ? LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS + 2000
    : LOCAL_NODE_INCOMPLETE_FRAME_TIMEOUT_MS;

export type LocalServerInput = {
  readonly executeControlRequest: (
    request: Exclude<
      LocalNodeRequestPayload,
      { readonly method: "node.shutdown" | "node.status" }
    >,
    commandId: string,
    invocationCredential?: Uint8Array,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;
  readonly localCredential: string;
  readonly paths: ResolvedProfilePaths;
  readonly requestForce: Effect.Effect<void>;
  readonly requestStop: Effect.Effect<void>;
  readonly status: () => Effect.Effect<LocalNodeStatusResult>;
};

type RuntimeServer = {
  readonly activeSockets: Set<Socket>;
  readonly server: Server;
};

type RequestAdmission = {
  readonly ordinary: Semaphore.Semaphore;
};

type RequestOutcome = {
  readonly mutation?: boolean;
  readonly rejected?: NodeRuntimeErrorCode;
  readonly response: LocalNodeResponseEnvelope;
  readonly stop: boolean;
};

const isNodeErrorCode = (error: unknown, code: string): boolean =>
  error instanceof Error && "code" in error && error.code === code;

const responseMetadata = (correlationId?: string) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response" as const,
  messageId: `response_${randomUUID().replaceAll("-", "")}`,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

const errorResponse = (
  error: NodeRuntimeError,
  correlationId?: string,
): LocalNodeResponseEnvelope =>
  localNodeResponseEnvelopeSchema.parse({
    ...responseMetadata(correlationId),
    payload: {
      error: {
        code: error.code,
        message: error.message,
        retryable: error.retryable,
      },
      ok: false,
    },
  });

const credentialsMatch = (expected: string, provided: string): boolean => {
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");

  return (
    expectedBytes.byteLength === providedBytes.byteLength &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
};

const statusResponse = Effect.fn("LocalServer.statusResponse")(function* (
  input: LocalServerInput,
  correlationId: string,
): Effect.fn.Return<LocalNodeResponseEnvelope> {
  const status = yield* input.status();
  const parsed = localNodeResponseEnvelopeSchema.safeParse({
    ...responseMetadata(correlationId),
    payload: { ok: true, result: status },
  });
  if (parsed.success) return parsed.data;
  return errorResponse(
    makeNodeRuntimeError(
      "internal_error",
      "The local node status projection is invalid.",
    ),
    correlationId,
  );
});

const successResponse = (
  result: LocalNodeSuccessResult,
  correlationId: string,
): LocalNodeResponseEnvelope =>
  localNodeResponseEnvelopeSchema.parse({
    ...responseMetadata(correlationId),
    payload: { ok: true, result },
  });

const shutdownResponse = (correlationId: string): LocalNodeResponseEnvelope =>
  localNodeResponseEnvelopeSchema.parse({
    ...responseMetadata(correlationId),
    payload: {
      ok: true,
      result: { accepted: true, method: "node.shutdown" },
    },
  });

const invalidRequest = (): RequestOutcome => ({
  rejected: "frame_invalid",
  response: errorResponse(
    makeNodeRuntimeError(
      "frame_invalid",
      "The local IPC request does not match the protocol schema.",
    ),
  ),
  stop: false,
});

const misdirectedRequest = (correlationId: string): RequestOutcome => ({
  rejected: "frame_invalid",
  response: errorResponse(
    makeNodeRuntimeError(
      "frame_invalid",
      "The local IPC request is not admitted on this channel.",
    ),
    correlationId,
  ),
  stop: false,
});

const authenticationFailure = (correlationId: string): RequestOutcome => ({
  rejected: "authentication_failed",
  response: errorResponse(
    makeNodeRuntimeError(
      "authentication_failed",
      "Local authentication failed.",
    ),
    correlationId,
  ),
  stop: false,
});

const saturatedRequest = (correlationId: string): RequestOutcome => ({
  rejected: "saturated",
  response: errorResponse(
    makeNodeRuntimeError(
      "saturated",
      "The local Maia node is saturated.",
      true,
    ),
    correlationId,
  ),
  stop: false,
});

type OrdinaryRequestAdmission = {
  readonly admission: RequestAdmission;
  readonly correlationId: string;
  readonly input: LocalServerInput;
  readonly invocationCredential?: Uint8Array;
  readonly request: Exclude<
    LocalNodeRequestPayload,
    { readonly method: "node.shutdown" | "node.status" }
  >;
};

const executeControlRequest = (context: OrdinaryRequestAdmission) =>
  context.input
    .executeControlRequest(
      context.request,
      context.correlationId,
      context.invocationCredential,
    )
    .pipe(
      Effect.map((result) => ({
        ...(context.request.method === "integration.apply.codex" ||
        context.request.method === "integration.remove.codex" ||
        context.request.method === "project.register" ||
        context.request.method === "session.inbox.ack" ||
        context.request.method === "session.message.send" ||
        context.request.method === "session.create" ||
        context.request.method === "session.start" ||
        context.request.method === "terminal.create" ||
        context.request.method === "turn.send" ||
        context.request.method === "workspace.repository.attach"
          ? { mutation: true as const }
          : {}),
        response: successResponse(result, context.correlationId),
        stop: false,
      })),
    );

const admitOrdinaryRequest = (context: OrdinaryRequestAdmission) =>
  context.admission.ordinary
    .withPermitsIfAvailable(1)(executeControlRequest(context))
    .pipe(
      Effect.map((admitted) =>
        Option.isSome(admitted)
          ? admitted.value
          : saturatedRequest(context.correlationId),
      ),
    );

type AuthenticatedRequestContext = {
  readonly admission: RequestAdmission;
  readonly channel: LocalServerChannel;
  readonly input: LocalServerInput;
  readonly request: LocalNodeAuthenticatedRequest;
};

const invocationAttachmentMethods = new Set<LocalNodeRequestPayload["method"]>([
  "context.show",
  "session.inbox.ack",
  "session.inbox.check",
  "session.message.send",
]);

const acceptsInvocationCredential = (
  credential: Uint8Array | undefined,
  method: LocalNodeRequestPayload["method"],
): boolean =>
  credential === undefined ||
  (credential.byteLength === 32 && invocationAttachmentMethods.has(method));

const authenticatedStatusOutcome = (
  input: LocalServerInput,
  correlationId: string,
): Effect.Effect<RequestOutcome> =>
  statusResponse(input, correlationId).pipe(
    Effect.map((response) => ({ response, stop: false })),
  );

const executeAuthenticatedRequest = (
  context: AuthenticatedRequestContext,
  invocationCredential?: Uint8Array,
): Effect.Effect<RequestOutcome, NodeRuntimeError> => {
  const { admission, channel, input, request } = context;
  const correlationId = request.request.messageId;
  if (
    !acceptsInvocationCredential(
      invocationCredential,
      request.request.payload.method,
    )
  )
    return Effect.succeed(authenticationFailure(correlationId));
  if (!acceptsLocalServerRequest(channel, request.request.payload))
    return Effect.succeed(misdirectedRequest(correlationId));
  if (request.request.payload.method === "node.status")
    return authenticatedStatusOutcome(input, correlationId);
  if (request.request.payload.method === "node.shutdown")
    return Effect.succeed({
      response: shutdownResponse(correlationId),
      stop: true,
    });
  return admitOrdinaryRequest({
    admission,
    correlationId,
    input,
    ...(invocationCredential === undefined ? {} : { invocationCredential }),
    request: request.request.payload,
  });
};

const authenticatedRequest = (
  context: AuthenticatedRequestContext,
): Effect.Effect<RequestOutcome, NodeRuntimeError> => {
  const { input, request } = context;
  const correlationId = request.request.messageId;
  if (!credentialsMatch(input.localCredential, request.authentication.token))
    return Effect.succeed(authenticationFailure(correlationId));
  if (request.invocationAuthentication === undefined)
    return executeAuthenticatedRequest(context);
  const credential = Buffer.from(
    request.invocationAuthentication.credential,
    "base64url",
  );
  return executeAuthenticatedRequest(context, credential).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        credential.fill(0);
      }),
    ),
  );
};

type HandleRequestContext = Omit<AuthenticatedRequestContext, "request"> & {
  readonly value: unknown;
};

const handleRequest = (
  context: HandleRequestContext,
): Effect.Effect<RequestOutcome, NodeRuntimeError> => {
  const parsed = localNodeAuthenticatedRequestSchema.safeParse(context.value);
  return parsed.success
    ? authenticatedRequest({ ...context, request: parsed.data }).pipe(
        Effect.catch((error) =>
          Effect.succeed({
            rejected: error.code,
            response: errorResponse(error, parsed.data.request.messageId),
            stop: false,
          }),
        ),
      )
    : Effect.succeed(invalidRequest());
};

type FrameResume = (effect: Effect.Effect<unknown, NodeRuntimeError>) => void;

class SocketFrameReader {
  #complete = false;
  #eventCount = 0;
  readonly #header = Buffer.alloc(LOCAL_NODE_FRAME_HEADER_BYTES);
  #headerBytes = 0;
  #payload: Buffer | undefined;
  #payloadBytes = 0;
  #totalBytes = 0;

  constructor(
    readonly socket: Socket,
    readonly resume: FrameResume,
  ) {}

  register(): Effect.Effect<unknown> {
    this.socket.on("close", this.onClose);
    this.socket.on("data", this.onData);
    this.socket.on("error", this.onError);
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  readonly onClose = (): void => {
    this.finish(
      Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The local IPC connection closed before a complete frame arrived.",
          true,
        ),
      ),
    );
  };

  readonly onError = (error: Error): void => {
    this.finish(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The local IPC connection failed.",
        ),
      ),
    );
  };

  readonly onData = (chunk: Buffer): void => {
    this.#eventCount += 1;
    this.#totalBytes += chunk.byteLength;
    if (
      this.#eventCount > LOCAL_NODE_MAX_FRAME_CHUNKS ||
      this.#totalBytes >
        MAX_LOCAL_NODE_FRAME_BYTES + LOCAL_NODE_FRAME_HEADER_BYTES
    ) {
      this.finish(
        Effect.fail(
          makeNodeRuntimeError(
            this.#totalBytes >
              MAX_LOCAL_NODE_FRAME_BYTES + LOCAL_NODE_FRAME_HEADER_BYTES
              ? "frame_too_large"
              : "frame_invalid",
            "The local IPC request exceeds its resource limits.",
          ),
        ),
      );
      return;
    }
    this.consume(chunk);
  };

  private cleanup(): void {
    this.socket.off("close", this.onClose);
    this.socket.off("data", this.onData);
    this.socket.off("error", this.onError);
  }

  private completeFrame(): void {
    try {
      const frame = Buffer.concat([
        this.#header,
        this.#payload ?? Buffer.alloc(0),
      ]);
      const decoded = decodeSingleFrame(frame);
      if (decoded.state === "complete")
        this.finish(Effect.succeed(decoded.value));
    } catch (error) {
      this.finish(
        Effect.fail(
          asNodeRuntimeError(
            error,
            "frame_invalid",
            "The local IPC request is invalid.",
          ),
        ),
      );
    }
  }

  private consumeHeader(chunk: Buffer): number | undefined {
    if (this.#headerBytes < this.#header.byteLength) {
      const bytes = Math.min(
        this.#header.byteLength - this.#headerBytes,
        chunk.byteLength,
      );
      chunk.copy(this.#header, this.#headerBytes, 0, bytes);
      this.#headerBytes += bytes;
      if (this.#headerBytes < this.#header.byteLength) return;
      const payloadLength = this.#header.readUInt32BE(0);
      if (payloadLength > MAX_LOCAL_NODE_FRAME_BYTES) {
        this.finish(
          Effect.fail(
            makeNodeRuntimeError(
              "frame_too_large",
              "The local IPC request exceeds the frame limit.",
            ),
          ),
        );
        return;
      }
      this.#payload = Buffer.alloc(payloadLength);
      return bytes;
    }
    return 0;
  }

  private consumePayload(chunk: Buffer, offset: number): void {
    const payload = this.#payload;
    if (payload === undefined) return;
    const payloadOffset = offset;
    const bytes = Math.min(
      payload.byteLength - this.#payloadBytes,
      chunk.byteLength - payloadOffset,
    );
    chunk.copy(
      payload,
      this.#payloadBytes,
      payloadOffset,
      payloadOffset + bytes,
    );
    this.#payloadBytes += bytes;
    const consumedOffset = payloadOffset + bytes;
    if (this.#payloadBytes !== payload.byteLength) return;
    if (consumedOffset !== chunk.byteLength) {
      this.finish(
        Effect.fail(
          makeNodeRuntimeError(
            "frame_invalid",
            "A local IPC connection may contain only one request frame.",
          ),
        ),
      );
      return;
    }
    this.completeFrame();
  }

  private consume(chunk: Buffer): void {
    const offset = this.consumeHeader(chunk);
    if (offset !== undefined) this.consumePayload(chunk, offset);
  }

  private finish(effect: Effect.Effect<unknown, NodeRuntimeError>): void {
    if (this.#complete) return;
    this.#complete = true;
    this.cleanup();
    this.resume(effect);
  }
}

const readFrame = (socket: Socket) =>
  Effect.callback<unknown, NodeRuntimeError>((resume) =>
    new SocketFrameReader(socket, resume).register(),
  ).pipe(
    Effect.timeout(incompleteFrameTimeout),
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "frame_invalid",
        "The local IPC request deadline expired.",
      ),
    ),
  );

const responseWriteFailure = (error: Error): NodeRuntimeError =>
  asNodeRuntimeError(
    error,
    "transport_failed",
    "The local IPC response failed.",
  );

type ResponseFrameResume = (
  effect: Effect.Effect<true, NodeRuntimeError>,
) => void;

class SocketResponseWriter {
  #settled = false;
  #writeCompleted = false;
  #settlement: NodeJS.Immediate | undefined;

  public constructor(
    private readonly socket: Socket,
    private readonly response: unknown,
    private readonly resume: ResponseFrameResume,
  ) {}

  public register(): Effect.Effect<void> {
    this.socket.once("close", this.onClose);
    this.socket.on("error", this.onError);
    this.socket.end(encodeFrame(this.response), this.onWriteComplete);
    return Effect.sync(this.cancel);
  }

  readonly cancel = (): void => {
    this.clearSettlement();
    if (!this.socket.destroyed) this.socket.destroy();
  };

  readonly onClose = (): void => {
    this.clearSettlement();
    this.cleanup();
    this.settle(
      this.#writeCompleted
        ? Effect.succeed(true)
        : Effect.fail(peerDisconnectedError()),
    );
  };

  readonly onError = (error: Error): void => {
    this.settle(Effect.fail(responseWriteFailure(error)));
  };

  readonly onWriteComplete = (): void => {
    this.#writeCompleted = true;
    this.#settlement = setImmediate(() => {
      this.settle(Effect.succeed(true));
    });
  };

  private cleanup(): void {
    this.socket.off("close", this.onClose);
    this.socket.off("error", this.onError);
  }

  private clearSettlement(): void {
    if (this.#settlement === undefined) return;
    clearImmediate(this.#settlement);
    this.#settlement = undefined;
  }

  private settle(effect: Effect.Effect<true, NodeRuntimeError>): void {
    if (this.#settled) return;
    this.#settled = true;
    this.clearSettlement();
    this.resume(effect);
  }
}

const writeRequestFrameCallback = (socket: Socket, response: unknown) =>
  Effect.callback<true, NodeRuntimeError>((resume) => {
    let settled = false;
    const finish = (effect: Effect.Effect<true, NodeRuntimeError>): void => {
      if (settled) return;
      settled = true;
      socket.off("close", onClose);
      socket.off("error", onError);
      resume(effect);
    };
    const onClose = (): void => {
      finish(Effect.fail(peerDisconnectedError()));
    };
    const onError = (error: Error): void => {
      finish(Effect.fail(responseWriteFailure(error)));
    };
    socket.once("close", onClose);
    socket.on("error", onError);
    socket.end(encodeFrame(response), () => {
      finish(Effect.succeed(true));
    });
    return Effect.sync(() => {
      if (settled) return;
      settled = true;
      socket.off("close", onClose);
      socket.off("error", onError);
      if (!socket.destroyed) socket.destroy();
    });
  });

const writeResponseFrameCallback = (socket: Socket, response: unknown) =>
  Effect.callback<true, NodeRuntimeError>((resume) =>
    new SocketResponseWriter(socket, response, resume).register(),
  );

export const writeFrame = (socket: Socket, response: unknown) =>
  writeRequestFrameCallback(socket, response).pipe(
    Effect.timeoutOrElse({
      duration: RESPONSE_WRITE_ADMISSION_TIMEOUT_MILLISECONDS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The local IPC response write deadline expired.",
            true,
          ),
        ),
    }),
  );

export const writeResponseFrame = (socket: Socket, response: unknown) =>
  writeResponseFrameCallback(socket, response).pipe(
    Effect.timeoutOrElse({
      duration: RESPONSE_WRITE_ADMISSION_TIMEOUT_MILLISECONDS,
      orElse: () =>
        Effect.fail(
          makeNodeRuntimeError(
            "deadline_exceeded",
            "The local IPC response write deadline expired.",
            true,
          ),
        ),
    }),
  );

const recordRequestRejection = (code: NodeRuntimeErrorCode) =>
  recordRejectedRequest(code).pipe(
    Effect.andThen(
      Effect.logWarning(
        "maia.node.ipc_request_rejected",
        new Map<string, unknown>([["code", code]]),
      ),
    ),
  );

export const writeHandledResponse = (socket: Socket, response: unknown) =>
  writeResponseFrame(socket, response).pipe(
    Effect.catch((error) => recordResponseTransportLoss(error.code)),
  );

const writeRequestFailure = Effect.fn("LocalServer.writeRequestFailure")(
  function* (socket: Socket, error: NodeRuntimeError) {
    yield* recordRequestRejection(error.code);
    if (socket.destroyed) return;
    yield* writeHandledResponse(socket, errorResponse(error));
  },
);

const shouldDropTestMutationResponse = (outcome: RequestOutcome): boolean =>
  process.env.MAIA_NODE_TEST_MODE === "1" &&
  process.env.MAIA_NODE_TEST_DROP_MUTATION_RESPONSE === "1" &&
  outcome.mutation === true;

const dropFirstTestMutationResponse = Effect.fn(
  "LocalServer.dropFirstTestMutationResponse",
)(function* (socket: Socket, input: LocalServerInput, outcome: RequestOutcome) {
  if (!shouldDropTestMutationResponse(outcome)) return false;
  const dropped = yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "Could not apply the mutation-response failure injection.",
      ),
    try: async () => {
      try {
        await writeFile(
          join(input.paths.runtimeDirectory, "mutation-response-drop.barrier"),
          "dropped\n",
          { encoding: "utf8", flag: "wx", mode: 0o600 },
        );
        return true;
      } catch (error) {
        if (isNodeErrorCode(error, "EEXIST")) return false;
        throw error;
      }
    },
  });
  if (dropped) socket.destroy();
  return dropped;
});

const peerDisconnectedError = (error?: Error): NodeRuntimeError =>
  error === undefined
    ? makeNodeRuntimeError(
        "transport_failed",
        "The local IPC peer disconnected before the request completed.",
        true,
      )
    : asNodeRuntimeError(
        error,
        "transport_failed",
        "The local IPC peer disconnected before the request completed.",
      );

const awaitPeerCloseCallback = (socket: Socket) =>
  Effect.callback<never, NodeRuntimeError>((resume) => {
    const finish = (error?: Error): void => {
      socket.off("close", onClose);
      socket.off("error", onError);
      resume(Effect.fail(peerDisconnectedError(error)));
    };
    const onClose = (): void => {
      finish();
    };
    const onError = (error: Error): void => {
      finish(error);
    };
    socket.once("close", onClose);
    socket.once("error", onError);
    return Effect.sync(() => {
      socket.off("close", onClose);
      socket.off("error", onError);
    });
  });

const awaitPeerClose = (socket: Socket) =>
  socket.destroyed
    ? Effect.fail(peerDisconnectedError())
    : awaitPeerCloseCallback(socket);

type ConnectionContext = {
  readonly activeSockets: Set<Socket>;
  readonly admission: RequestAdmission;
  readonly channel: LocalServerChannel;
  readonly input: LocalServerInput;
};

const serveConnection = Effect.fn("LocalServer.serveConnection")(function* (
  socket: Socket,
  context: ConnectionContext,
) {
  const request = yield* readFrame(socket);
  const outcome = yield* Effect.raceFirst(
    handleRequest({
      admission: context.admission,
      channel: context.channel,
      input: context.input,
      value: request,
    }),
    awaitPeerClose(socket),
  );
  if (outcome.rejected !== undefined) {
    yield* recordRequestRejection(outcome.rejected);
  }
  if (yield* dropFirstTestMutationResponse(socket, context.input, outcome)) {
    context.activeSockets.delete(socket);
    return;
  }
  yield* writeHandledResponse(socket, outcome.response);
  if (outcome.stop) yield* context.input.requestStop;
  context.activeSockets.delete(socket);
});

const runConnection = (socket: Socket, context: ConnectionContext) =>
  serveConnection(socket, context).pipe(
    Effect.catch((error) => writeRequestFailure(socket, error)),
    Effect.ensuring(
      Effect.sync(() => {
        context.activeSockets.delete(socket);
        socket.destroy();
      }),
    ),
  );

type ConnectionRunner = (effect: Effect.Effect<unknown>) => unknown;

type ConnectionHandler = ConnectionContext & {
  readonly address: string;
  readonly maxConnections: number;
  readonly run: ConnectionRunner;
};

type TestBarrierOptions = {
  readonly enabled: boolean;
  readonly failureMessage: string;
  readonly name: string;
};

const writeTestBarrier = (
  input: LocalServerInput,
  options: TestBarrierOptions,
) => {
  if (process.env.MAIA_NODE_TEST_MODE !== "1" || !options.enabled) {
    return Effect.void;
  }
  const path = join(input.paths.runtimeDirectory, options.name);
  return Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(error, "transport_failed", options.failureMessage),
    try: async () => {
      try {
        await writeFile(path, "acknowledged\n", {
          encoding: "utf8",
          flag: "wx",
          mode: 0o600,
        });
      } catch (error) {
        if (isNodeErrorCode(error, "EEXIST")) return;
        throw error;
      }
    },
  }).pipe(Effect.orDie);
};

const writeTestConnectionCapacityBarrier = (input: LocalServerInput) =>
  writeTestBarrier(input, {
    enabled: process.env.MAIA_NODE_TEST_CONNECTION_CAPACITY_BARRIER === "1",
    failureMessage: "Could not acknowledge the connection-capacity test event.",
    name: "connection-capacity.barrier",
  });

const writeTestConnectionDropBarrier = (input: LocalServerInput) =>
  writeTestBarrier(input, {
    enabled: process.env.MAIA_NODE_TEST_CONNECTION_DROP_BARRIER === "1",
    failureMessage: "Could not acknowledge the connection-limit test event.",
    name: "connection-drop.barrier",
  });

const recordConnectionLimit = (input: LocalServerInput) =>
  recordRejectedRequest("connection_limit").pipe(
    Effect.andThen(writeTestConnectionDropBarrier(input)),
  );

const runAcceptedConnection = (
  socket: Socket,
  handler: ConnectionHandler,
): void => {
  if (handler.activeSockets.size === handler.maxConnections) {
    void handler.run(writeTestConnectionCapacityBarrier(handler.input));
  }
  socket.setNoDelay(true);
  void handler.run(
    runConnection(socket, handler).pipe(
      Effect.withSpan("maia.node.ipc.request", { root: true }),
    ),
  );
};

const beginClose = (server: Server, closed: Deferred.Deferred<true>): void => {
  if (!server.listening) {
    Deferred.doneUnsafe(closed, Effect.succeed(true));
    return;
  }
  server.close((error) => {
    Deferred.doneUnsafe(
      closed,
      error === undefined
        ? Effect.succeed(true)
        : Effect.logError(
            "maia.node.ipc_close_failed",
            new Map<string, unknown>([["code", "transport_failed"]]),
          ).pipe(Effect.as(true)),
    );
  });
};

const closeServer = Effect.fn("LocalServer.close")(function* (
  runtime: RuntimeServer,
  requestForce: Effect.Effect<unknown>,
) {
  const closed = yield* Deferred.make<true>();
  yield* Effect.sync(() => {
    beginClose(runtime.server, closed);
  });
  const graceful = yield* Deferred.await(closed).pipe(
    Effect.timeoutOption(GRACEFUL_DRAIN_TIMEOUT_MILLISECONDS),
  );
  if (Option.isSome(graceful)) return;

  yield* requestForce;
  yield* Effect.sync(() => {
    runtime.activeSockets.forEach((socket) => socket.destroy());
  });
  const forced = yield* Deferred.await(closed).pipe(
    Effect.timeoutOption(FORCED_CLEANUP_TIMEOUT),
  );
  if (Option.isNone(forced)) {
    yield* Effect.logError(
      "maia.node.ipc_forced_close_deadline",
      new Map<string, unknown>([["code", "resource_cleanup_failed"]]),
    );
  }
});

const probeEndpoint = (address: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = createConnection(address);
    const finish = (active: boolean): void => {
      socket.destroy();
      resume(Effect.succeed(active));
    };
    socket.once("connect", () => {
      finish(true);
    });
    socket.once("error", () => {
      finish(false);
    });
    return Effect.sync(() => socket.destroy());
  }).pipe(
    Effect.timeoutOption(ENDPOINT_PROBE_TIMEOUT),
    Effect.map(Option.getOrElse(() => false)),
  );

const inspectUnixEndpoint = (address: string) =>
  Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "path_invalid",
        "Could not inspect the local IPC endpoint.",
      ),
    try: async () => {
      try {
        return await lstat(address);
      } catch (error) {
        if (isNodeErrorCode(error, "ENOENT")) return;
        throw error;
      }
    },
  });

const validateUnixEndpoint = (
  metadata: Awaited<ReturnType<typeof lstat>>,
): Effect.Effect<void, NodeRuntimeError> => {
  if (!metadata.isSocket() || metadata.isSymbolicLink()) {
    return Effect.fail(
      makeNodeRuntimeError(
        "path_invalid",
        "The Maia local endpoint path is unsafe.",
      ),
    );
  }
  if (
    typeof process.getuid === "function" &&
    metadata.uid !== process.getuid()
  ) {
    return Effect.fail(
      makeNodeRuntimeError(
        "path_invalid",
        "The Maia local endpoint belongs to another user.",
      ),
    );
  }
  return Effect.void;
};

const removeStaleUnixEndpoint = Effect.fn(
  "LocalServer.removeStaleUnixEndpoint",
)(function* (address: string) {
  const metadata = yield* inspectUnixEndpoint(address);
  if (metadata === undefined) return;
  yield* validateUnixEndpoint(metadata);
  if (yield* probeEndpoint(address)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "already_running",
        "Another process already owns the Maia local endpoint.",
        true,
      ),
    );
  }
  yield* Effect.tryPromise({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "Could not remove a stale local endpoint.",
      ),
    try: () => unlink(address),
  });
});

const connectEndpoint = (address: string) =>
  Effect.callback<Socket, NodeRuntimeError>((resume) => {
    const socket = createConnection(address);
    const onError = (error: Error): void => {
      socket.off("connect", onConnect);
      resume(
        Effect.fail(
          asNodeRuntimeError(
            error,
            "transport_failed",
            "Could not connect to the Maia local IPC endpoint.",
          ),
        ),
      );
    };
    const onConnect = (): void => {
      socket.off("error", onError);
      resume(Effect.succeed(socket));
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
    return Effect.sync(() => socket.destroy());
  });

const readinessRequest = (token: string) => ({
  authentication: { scheme: "maia.local.bearer/v1", token },
  request: {
    kind: "request",
    messageId: `readiness_${randomUUID().replaceAll("-", "")}`,
    payload: { method: "node.status", parameters: {} },
    protocolVersion: MAIA_PROTOCOL_VERSION,
  },
});

const verifyResponse = (
  value: unknown,
  expectedInstanceId: string,
): Effect.Effect<void, NodeRuntimeError> => {
  const response = localNodeResponseEnvelopeSchema.safeParse(value);
  if (
    !response.success ||
    !response.data.payload.ok ||
    response.data.payload.result.method !== "node.status" ||
    response.data.payload.result.instanceId !== expectedInstanceId
  ) {
    return Effect.fail(
      makeNodeRuntimeError(
        "transport_failed",
        "The local IPC readiness probe returned an invalid response.",
      ),
    );
  }
  return Effect.void;
};

const verifyEndpoint = (input: LocalServerInput, address: string) =>
  Effect.acquireUseRelease(
    connectEndpoint(address),
    (socket) =>
      Effect.gen(function* () {
        yield* writeFrame(socket, readinessRequest(input.localCredential));
        const response = yield* readFrame(socket);
        const status = yield* input.status();
        yield* verifyResponse(response, status.instanceId);
      }),
    (socket) => Effect.sync(() => socket.destroy()),
  ).pipe(
    Effect.timeout(READINESS_PROBE_TIMEOUT),
    Effect.mapError((error) =>
      asNodeRuntimeError(
        error,
        "transport_failed",
        "The local IPC readiness probe failed.",
      ),
    ),
  );

const protectUnixEndpoint = (input: LocalServerInput, address: string) =>
  input.paths.transport === "unix"
    ? Effect.tryPromise({
        catch: (error) =>
          asNodeRuntimeError(
            error,
            "transport_failed",
            "Could not protect the local IPC endpoint.",
          ),
        try: () => chmod(address, 0o600),
      })
    : Effect.void;

type ChannelAcquisition = {
  readonly admission: RequestAdmission;
  readonly channel: LocalServerChannelDefinition;
  readonly input: LocalServerInput;
  readonly run: ConnectionRunner;
};

const acquireChannel = Effect.fn("LocalServer.acquireChannel")(function* (
  context: ChannelAcquisition,
) {
  const activeSockets = new Set<Socket>();
  const handler: ConnectionHandler = {
    activeSockets,
    address: context.channel.address,
    admission: context.admission,
    channel: context.channel.channel,
    input: context.input,
    maxConnections: context.channel.maxConnections,
    run: context.run,
  };
  yield* Effect.acquireRelease(
    acquireLocalServerListener({
      activeSockets,
      address: handler.address,
      maxConnections: handler.maxConnections,
      onAccepted: (socket) => {
        runAcceptedConnection(socket, handler);
      },
      onLimit: () => {
        void handler.run(recordConnectionLimit(handler.input));
      },
    }),
    (server) =>
      closeServer({ activeSockets, server }, context.input.requestForce),
  );
});

const prepareChannelEndpoints = (
  input: LocalServerInput,
  channels: readonly LocalServerChannelDefinition[],
) =>
  input.paths.transport === "unix"
    ? Effect.all(
        channels.map((channel) => removeStaleUnixEndpoint(channel.address)),
        {
          concurrency: 2,
          discard: true,
        },
      )
    : Effect.void;

const protectChannelEndpoints = (
  input: LocalServerInput,
  channels: readonly LocalServerChannelDefinition[],
) =>
  Effect.all(
    channels.map((channel) => protectUnixEndpoint(input, channel.address)),
    { concurrency: 2, discard: true },
  );

const listen = Effect.fn("LocalServer.listen")(function* (
  input: LocalServerInput,
): Effect.fn.Return<void, NodeRuntimeError, Scope.Scope> {
  const channels = localServerChannelDefinitions(input.paths);
  yield* prepareChannelEndpoints(input, channels);
  const admission: RequestAdmission = {
    ordinary: Semaphore.makeUnsafe(ORDINARY_REQUEST_LIMIT),
  };
  const run = yield* FiberSet.makeRuntime<never, unknown, never>();
  yield* Effect.all(
    channels.map((channel) =>
      acquireChannel({ admission, channel, input, run }),
    ),
    { concurrency: 2, discard: true },
  );
  yield* protectChannelEndpoints(input, channels);
  yield* verifyEndpoint(input, channels[1].address);
  yield* Effect.logInfo(
    "maia.node.ipc_ready",
    new Map<string, unknown>([["transport", input.paths.transport]]),
  );
});

export class LocalServer extends Context.Service<
  LocalServer,
  { readonly listen: typeof listen }
>()("@maiaos/node/runtime/LocalServer") {
  static readonly layer = Layer.succeed(
    LocalServer,
    LocalServer.of({ listen }),
  );
}
