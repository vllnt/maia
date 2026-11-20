import {
  BRIDGE_PROTOCOL,
  type BridgeRequestFrame,
  type BridgeServerFrame,
  type LocalNodeStatusResult,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  MAX_BRIDGE_STREAMS,
  type NodeApiEndpoint,
  nodeApiHttpRequestSchema,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  protocolIncompatibility,
  sessionAttachSubscribeSchema,
} from "@maiaos/protocol";
import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { connectNodeApi, createNodeApiTransport } from "@maiaos/sdk/node";
import {
  decodeClientFrame,
  encodeFrame,
  type FrameLine,
  makeSessionAttachStream,
  splitFrameLines,
} from "@maiaos/sdk/node/effect";
import {
  type Cause,
  Data,
  Duration,
  Effect,
  Fiber,
  FiberSet,
  Logger,
  type PlatformError,
  Queue,
  Semaphore,
  Stdio,
  Stream,
} from "effect";

import { readLocalCredential } from "../../runtime/index.js";

import {
  type BridgeOverloaded,
  handleSubscribe,
  handleUnsubscribe,
  monotonicMillis,
  replyAside,
  stopStreams,
  type StreamAttach,
  type StreamSession,
} from "./streams.js";

export const BRIDGE_EXIT_UNAVAILABLE = 69;
export const BRIDGE_EXIT_PROTOCOL = 65;
/** How long shutdown waits for in-flight work and the output to finish before it cuts them. */
const SHUTDOWN_DRAIN = Duration.seconds(5);

export type BridgeServerOptions = {
  readonly profile: string;
  readonly runtimeRootOverride?: string;
  readonly version: string;
};

type Connected = {
  /** Opens a Session's frames over the loopback socket with the host credential. */
  readonly attach: StreamAttach;
  /** The same loopback transport with the coordinator mark beside the bearer. */
  readonly coordinator: MaiaTransport;
  readonly status: LocalNodeStatusResult;
  readonly transport: MaiaTransport;
};

/** The queue of frames to write, and when the writer last made progress. */
export type Output = {
  /** The monotonic time in milliseconds when the writer last finished a frame or began one. */
  at: number;
  readonly queue: Queue.Queue<string, Cause.Done>;
};

class BridgeProtocolViolation extends Data.TaggedError(
  "BridgeProtocolViolation",
)<{ readonly reason: "frame_invalid" | "frame_too_large" }> {}

const unavailable = (
  reason: "credential_unavailable" | "node_unavailable",
  message: string,
): BridgeServerFrame => ({
  message,
  protocol: BRIDGE_PROTOCOL,
  reason,
  type: "unavailable",
});

const discover = (options: BridgeServerOptions) =>
  Effect.tryPromise({
    catch: () =>
      unavailable(
        "node_unavailable",
        `No ready Maia Node answers for profile ${options.profile} on this host.`,
      ),
    try: (signal) =>
      connectNodeApi({
        profile: options.profile,
        ...(options.runtimeRootOverride === undefined
          ? {}
          : { runtimeRootOverride: options.runtimeRootOverride }),
        signal,
      }),
  });

/** Validates a bridged subscribe, then streams the Session's frames; the host credential never leaves this process. */
const sessionAttach =
  (credential: string, endpoint: NodeApiEndpoint): StreamAttach =>
  (envelope) =>
    Effect.try({
      catch: () =>
        new MaiaClientError(
          "invalid_request",
          "The bridged subscribe failed runtime validation.",
        ),
      try: () =>
        sessionAttachSubscribeSchema.parse({
          ...envelope,
          authentication: { scheme: "maia.node.bearer/v1", token: credential },
        }),
    }).pipe(
      Effect.map(({ authentication: _credential, ...request }) =>
        makeSessionAttachStream({ credential, endpoint, request }),
      ),
    );

/**
 * Discovers this host's Node the way every local client does (descriptor,
 * credential and an authenticated node.status identity proof), then keeps a
 * loopback HTTP transport to it, and one that marks a coordinator's requests.
 * The credential stays in this process.
 */
const connect = (
  options: BridgeServerOptions,
): Effect.Effect<Connected, BridgeServerFrame> =>
  Effect.gen(function* () {
    const connection = yield* discover(options);
    const credential = yield* readLocalCredential(
      connection.descriptor.credentialPath,
    ).pipe(
      Effect.mapError(() =>
        unavailable(
          "credential_unavailable",
          "The bridge could not read the Node's local credential.",
        ),
      ),
    );
    const loopback = { credential, endpoint: connection.descriptor.endpoint };
    return {
      attach: sessionAttach(credential, connection.descriptor.endpoint),
      coordinator: createNodeApiTransport({
        ...loopback,
        principal: "coordinator",
      }),
      status: connection.status,
      transport: createNodeApiTransport(loopback),
    };
  });

const failureFrame = (messageId: string, error: unknown): BridgeServerFrame =>
  error instanceof MaiaClientError
    ? {
        code: error.code,
        message: error.message.slice(0, 1024),
        messageId,
        ...(error.remoteError === undefined
          ? {}
          : { remoteError: { ...error.remoteError } }),
        type: "failure",
      }
    : {
        code: "transport_failure",
        message: "The bridge could not forward the request.",
        messageId,
        type: "failure",
      };

const responseFrame = (
  messageId: string,
  response: unknown,
): BridgeServerFrame =>
  typeof response === "object" && response !== null
    ? { envelope: { ...response }, type: "response" }
    : failureFrame(
        messageId,
        new MaiaClientError(
          "invalid_response",
          "The Node returned no response envelope.",
        ),
      );

/** A request outside the protocol window gets the update prompt here, as it would from the Node. */
const refuseIncompatible = (envelope: Record<string, unknown>) => {
  const incompatible = protocolIncompatibility(envelope);
  return incompatible === undefined
    ? Effect.void
    : Effect.fail(
        new MaiaClientError("remote_error", incompatible.message, {
          remoteError: {
            code: PROTOCOL_INCOMPATIBLE_ERROR_CODE,
            message: incompatible.message,
            retryable: false,
          },
        }),
      );
};

/** The bridge validates each request too, so nothing malformed reaches the Node. */
const forward = (
  transport: MaiaTransport,
  messageId: string,
  envelope: Record<string, unknown>,
): Effect.Effect<BridgeServerFrame> =>
  refuseIncompatible(envelope).pipe(
    Effect.andThen(
      Effect.try({
        catch: () =>
          new MaiaClientError(
            "invalid_request",
            "The bridged request failed runtime validation.",
          ),
        try: () => nodeApiHttpRequestSchema.parse(envelope),
      }),
    ),
    Effect.flatMap((request) =>
      Effect.tryPromise({
        catch: (error) => error,
        try: (signal) => transport.request(request, { signal }),
      }),
    ),
    Effect.map((response) => responseFrame(messageId, response)),
    Effect.catch((error) => Effect.succeed(failureFrame(messageId, error))),
  );

/** What the bridge forwards to: the Node's transports and its stream opener. */
export type BridgeBackend = Pick<
  Connected,
  "attach" | "coordinator" | "transport"
>;

type Session = BridgeBackend &
  StreamSession & { readonly permits: Semaphore.Semaphore };

const saturated = (messageId: string): BridgeServerFrame =>
  failureFrame(
    messageId,
    new MaiaClientError(
      "saturated",
      "The bridge already forwards its maximum number of requests.",
    ),
  );

const reply = (session: Session, frame: BridgeServerFrame) =>
  Queue.offer(session.output, encodeFrame(frame));

/**
 * Forwards one request on its own fiber while a permit is free, and answers
 * `saturated` aside otherwise, so the reader never waits on the output and a
 * client that writes without reading cannot grow the bridge's memory. A coordinator's request goes with the
 * coordinator mark, which narrows the bearer's authority on the Node.
 */
const handleRequest = (
  session: Session,
  { envelope, principal }: BridgeRequestFrame,
): Effect.Effect<void, BridgeOverloaded> => {
  const messageId = String(envelope.messageId);
  const transport =
    principal === undefined ? session.transport : session.coordinator;
  return session.permits.takeIfAvailable(1).pipe(
    Effect.flatMap((admitted): Effect.Effect<unknown, BridgeOverloaded> =>
      admitted
        ? FiberSet.run(
            session.fibers,
            forward(transport, messageId, envelope).pipe(
              Effect.flatMap((frame) => reply(session, frame)),
              Effect.ensuring(session.permits.release(1)),
            ),
          )
        : replyAside(session, saturated(messageId)),
    ),
    Effect.asVoid,
  );
};

const handleLine =
  (session: Session) =>
  (
    line: FrameLine,
  ): Effect.Effect<unknown, BridgeOverloaded | BridgeProtocolViolation> => {
    if (line._tag === "Overflow") {
      return Effect.fail(
        new BridgeProtocolViolation({ reason: "frame_too_large" }),
      );
    }
    const frame =
      line._tag === "Line" ? decodeClientFrame(line.text) : undefined;
    if (frame === undefined)
      return Effect.fail(
        new BridgeProtocolViolation({ reason: "frame_invalid" }),
      );
    if (frame.type === "subscribe") return handleSubscribe(session, frame);
    return frame.type === "unsubscribe"
      ? handleUnsubscribe(session, frame.messageId)
      : handleRequest(session, frame);
  };

const exitFor = (
  error:
    BridgeOverloaded | BridgeProtocolViolation | PlatformError.PlatformError,
) => {
  if (error._tag === "BridgeProtocolViolation")
    return Effect.logError(
      "maia.node.bridge.protocol_violation",
      error.reason,
    ).pipe(Effect.as(BRIDGE_EXIT_PROTOCOL));
  return Effect.logError(
    error._tag === "BridgeOverloaded"
      ? "maia.node.bridge.overloaded"
      : "maia.node.bridge.stdin_failed",
  ).pipe(Effect.as(BRIDGE_EXIT_UNAVAILABLE));
};

/**
 * Stops the streams and waits a while for in-flight work. A reader of standard
 * output that stopped keeps writers waiting, so the drain cuts them after its
 * deadline and the bridge still exits and closes its sockets.
 */
const shutdown = (session: Session) =>
  stopStreams(session).pipe(
    Effect.andThen(FiberSet.awaitEmpty(session.fibers)),
    Effect.timeout(SHUTDOWN_DRAIN),
    Effect.ignore,
    Effect.ensuring(FiberSet.clear(session.fibers)),
  );

/** Serves frames from standard input until it ends, then stops the streams and drains the requests. */
export const serveRequests = (
  stdio: Stdio.Stdio,
  output: Output,
  backend: BridgeBackend,
) =>
  Effect.gen(function* () {
    const session: Session = {
      attach: backend.attach,
      coordinator: backend.coordinator,
      fibers: yield* FiberSet.make<unknown, never>(),
      output: output.queue,
      permits: yield* Semaphore.make(MAX_BRIDGE_IN_FLIGHT),
      progress: output,
      refusals: yield* Semaphore.make(MAX_BRIDGE_STREAMS),
      streams: new Map(),
      transport: backend.transport,
    };
    const code = yield* stdio.stdin.pipe(
      splitFrameLines(MAX_BRIDGE_FRAME_BYTES),
      Stream.runForEach((lines) =>
        Effect.forEach(lines, handleLine(session), { discard: true }),
      ),
      Effect.as(0),
      Effect.catch(exitFor),
    );
    yield* shutdown(session);
    return code;
  });

const readyFrame = (
  connected: Connected,
  version: string,
): BridgeServerFrame => ({
  protocol: BRIDGE_PROTOCOL,
  status: { ...connected.status },
  type: "ready",
  version,
});

const greetAndServe = (
  stdio: Stdio.Stdio,
  output: Output,
  options: BridgeServerOptions,
) =>
  Effect.result(connect(options)).pipe(
    Effect.flatMap((outcome) =>
      outcome._tag === "Failure"
        ? Queue.offer(output.queue, encodeFrame(outcome.failure)).pipe(
            Effect.as(BRIDGE_EXIT_UNAVAILABLE),
          )
        : Queue.offer(
            output.queue,
            encodeFrame(readyFrame(outcome.success, options.version)),
          ).pipe(Effect.andThen(serveRequests(stdio, output, outcome.success))),
    ),
  );

const markProgress = (output: Output) =>
  Effect.flatMap(monotonicMillis, (now) =>
    Effect.sync(() => {
      output.at = now;
    }),
  );

/**
 * Writes the frames to standard output one at a time. A frame counts as
 * finished when the writer asks for the next one, and as begun when it takes
 * it, so a wait for room can tell a slow reader from a stopped one.
 */
export const writeFrames = (stdio: Stdio.Stdio, output: Output) =>
  Stream.fromEffectRepeat(
    markProgress(output).pipe(
      Effect.andThen(Queue.take(output.queue)),
      Effect.tap(() => markProgress(output)),
    ),
  ).pipe(
    Stream.run(stdio.stdout({ endOnDone: false })),
    Effect.ignore,
    Effect.ensuring(Queue.shutdown(output.queue)),
  );

/**
 * `maia-node bridge`: serves the Node API over standard input and output for
 * one SSH session. Standard output carries frames and nothing else: every
 * log line, from the bridge or the SDK it runs, goes to standard error. End
 * of input stops the streams, drains in-flight requests and exits 0.
 */
export const serveBridge = (
  options: BridgeServerOptions,
): Effect.Effect<number, never, Stdio.Stdio> =>
  Effect.scoped(
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const output: Output = {
        at: yield* monotonicMillis,
        queue: yield* Queue.bounded<string, Cause.Done>(
          MAX_BRIDGE_IN_FLIGHT * 2,
        ),
      };
      const writer = yield* writeFrames(stdio, output).pipe(Effect.forkScoped);
      const code = yield* greetAndServe(stdio, output, options);
      yield* Queue.end(output.queue);
      yield* Fiber.join(writer).pipe(
        Effect.timeout(SHUTDOWN_DRAIN),
        Effect.ignore,
      );
      return code;
    }),
  ).pipe(Effect.provideService(Logger.LogToStderr, true));
