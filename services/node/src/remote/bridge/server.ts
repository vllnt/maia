import {
  BRIDGE_PROTOCOL,
  type BridgeRequestFrame,
  type BridgeServerFrame,
  type LocalNodeStatusResult,
  MAX_BRIDGE_FRAME_BYTES,
  MAX_BRIDGE_IN_FLIGHT,
  nodeApiHttpRequestSchema,
} from "@maiaos/protocol";
import { MaiaClientError, type MaiaTransport } from "@maiaos/sdk";
import { connectNodeApi, createNodeApiTransport } from "@maiaos/sdk/node";
import {
  decodeRequestFrame,
  encodeFrame,
  type FrameLine,
  splitFrameLines,
} from "@maiaos/sdk/node/effect";
import {
  type Cause,
  Data,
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

export const BRIDGE_EXIT_UNAVAILABLE = 69;
export const BRIDGE_EXIT_PROTOCOL = 65;

export type BridgeServerOptions = {
  readonly profile: string;
  readonly runtimeRootOverride?: string;
  readonly version: string;
};

type Connected = {
  /** The same loopback transport with the coordinator mark beside the bearer. */
  readonly coordinator: MaiaTransport;
  readonly status: LocalNodeStatusResult;
  readonly transport: MaiaTransport;
};

type Output = Queue.Queue<string, Cause.Done>;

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

/** The bridge validates each request too, so nothing malformed reaches the Node. */
const forward = (
  transport: MaiaTransport,
  messageId: string,
  envelope: Record<string, unknown>,
): Effect.Effect<BridgeServerFrame> =>
  Effect.try({
    catch: () =>
      new MaiaClientError(
        "invalid_request",
        "The bridged request failed runtime validation.",
      ),
    try: () => nodeApiHttpRequestSchema.parse(envelope),
  }).pipe(
    Effect.flatMap((request) =>
      Effect.tryPromise({
        catch: (error) => error,
        try: (signal) => transport.request(request, { signal }),
      }),
    ),
    Effect.map((response) => responseFrame(messageId, response)),
    Effect.catch((error) => Effect.succeed(failureFrame(messageId, error))),
  );

type Session = Pick<Connected, "coordinator" | "transport"> & {
  readonly fibers: FiberSet.FiberSet<unknown, never>;
  readonly output: Output;
  readonly permits: Semaphore.Semaphore;
};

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
 * `saturated` inline otherwise. Inline replies wait for room in the output
 * queue, so a client that writes without reading stops the bridge reading
 * instead of growing its memory. A coordinator's request goes with the
 * coordinator mark, which narrows the bearer's authority on the Node.
 */
const handleRequest = (
  session: Session,
  { envelope, principal }: BridgeRequestFrame,
): Effect.Effect<void> => {
  const messageId = String(envelope.messageId);
  const transport =
    principal === undefined ? session.transport : session.coordinator;
  return session.permits.takeIfAvailable(1).pipe(
    Effect.flatMap((admitted): Effect.Effect<unknown> =>
      admitted
        ? FiberSet.run(
            session.fibers,
            forward(transport, messageId, envelope).pipe(
              Effect.flatMap((frame) => reply(session, frame)),
              Effect.ensuring(session.permits.release(1)),
            ),
          )
        : reply(session, saturated(messageId)),
    ),
    Effect.asVoid,
  );
};

const handleLine =
  (session: Session) =>
  (line: FrameLine): Effect.Effect<unknown, BridgeProtocolViolation> => {
    if (line._tag === "Overflow") {
      return Effect.fail(
        new BridgeProtocolViolation({ reason: "frame_too_large" }),
      );
    }
    const frame =
      line._tag === "Line" ? decodeRequestFrame(line.text) : undefined;
    return frame === undefined
      ? Effect.fail(new BridgeProtocolViolation({ reason: "frame_invalid" }))
      : handleRequest(session, frame);
  };

const exitFor = (
  error: BridgeProtocolViolation | PlatformError.PlatformError,
) =>
  error._tag === "BridgeProtocolViolation"
    ? Effect.logError("maia.node.bridge.protocol_violation", error.reason).pipe(
        Effect.as(BRIDGE_EXIT_PROTOCOL),
      )
    : Effect.logError("maia.node.bridge.stdin_failed").pipe(
        Effect.as(BRIDGE_EXIT_UNAVAILABLE),
      );

const serveRequests = (
  stdio: Stdio.Stdio,
  output: Output,
  connected: Connected,
) =>
  Effect.gen(function* () {
    const session: Session = {
      coordinator: connected.coordinator,
      fibers: yield* FiberSet.make<unknown, never>(),
      output,
      permits: yield* Semaphore.make(MAX_BRIDGE_IN_FLIGHT),
      transport: connected.transport,
    };
    const code = yield* stdio.stdin.pipe(
      splitFrameLines(MAX_BRIDGE_FRAME_BYTES),
      Stream.runForEach((lines) =>
        Effect.forEach(lines, handleLine(session), { discard: true }),
      ),
      Effect.as(0),
      Effect.catch(exitFor),
    );
    yield* FiberSet.awaitEmpty(session.fibers);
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
        ? Queue.offer(output, encodeFrame(outcome.failure)).pipe(
            Effect.as(BRIDGE_EXIT_UNAVAILABLE),
          )
        : Queue.offer(
            output,
            encodeFrame(readyFrame(outcome.success, options.version)),
          ).pipe(Effect.andThen(serveRequests(stdio, output, outcome.success))),
    ),
  );

/**
 * `maia-node bridge`: serves the Node API over standard input and output for
 * one SSH session. Standard output carries frames and nothing else: every
 * log line, from the bridge or the SDK it runs, goes to standard error. End
 * of input drains in-flight requests and exits 0.
 */
export const serveBridge = (
  options: BridgeServerOptions,
): Effect.Effect<number, never, Stdio.Stdio> =>
  Effect.scoped(
    Effect.gen(function* () {
      const stdio = yield* Stdio.Stdio;
      const output: Output = yield* Queue.bounded<string, Cause.Done>(
        MAX_BRIDGE_IN_FLIGHT * 2,
      );
      const writer = yield* Stream.fromQueue(output).pipe(
        Stream.run(stdio.stdout({ endOnDone: false })),
        Effect.ignore,
        Effect.ensuring(Queue.shutdown(output)),
        Effect.forkScoped,
      );
      const code = yield* greetAndServe(stdio, output, options);
      yield* Queue.end(output);
      yield* Fiber.join(writer);
      return code;
    }),
  ).pipe(Effect.provideService(Logger.LogToStderr, true));
