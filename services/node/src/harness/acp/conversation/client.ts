import {
  type AgentRequestMethod,
  type AgentRequestParamsByMethod,
  type AgentRequestResponsesByMethod,
  client,
  ndJsonStream,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type SessionNotification,
} from "@agentclientprotocol/sdk";
import { Effect, FiberSet, type Scope, Stream } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
} from "../../../runtime/errors/index.js";
import type { ManagedProcessInput } from "../../../runtime/process/resource/index.js";

/** The JSON-RPC code an ACP agent answers with when it has no sign-in. */
const AUTH_REQUIRED = -32_000;

/** The largest message the adapter reads from an agent. */
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;

/** What the agent asks of Maia while a Session runs. */
export type AcpClientHandlers = {
  readonly permission: (
    request: RequestPermissionRequest,
  ) => Effect.Effect<RequestPermissionResponse>;
  readonly update: (notification: SessionNotification) => Effect.Effect<void>;
};

/** The agent side of one connection, with every call lifted into Effect. */
export type AcpPeer = {
  /** Ends when the connection closes, whatever the cause. */
  readonly closed: Effect.Effect<void>;
  readonly notifyCancel: (
    sessionId: string,
  ) => Effect.Effect<void, NodeRuntimeError>;
  readonly request: <TMethod extends AgentRequestMethod>(
    method: TMethod,
    parameters: AgentRequestParamsByMethod[TMethod],
  ) => Effect.Effect<AgentRequestResponsesByMethod[TMethod], NodeRuntimeError>;
  /** A method outside the protocol that an entry names, such as a steer. */
  readonly requestExtension: (
    method: string,
    parameters: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<unknown, NodeRuntimeError>;
};

const errorCode = (cause: unknown): number | undefined => {
  if (typeof cause !== "object" || cause === null) return undefined;
  const code: unknown = Reflect.get(cause, "code");
  return typeof code === "number" ? code : undefined;
};

const errorMessage = (cause: unknown): string => {
  if (typeof cause !== "object" || cause === null) return "no reason given";
  const message: unknown = Reflect.get(cause, "message");
  return typeof message === "string" && message !== ""
    ? message
    : "no reason given";
};

/**
 * A refused or failed call as a Node error: an agent that is not signed in
 * fails as `authentication_failed`, so the adapter can say what to run.
 */
export const acpFailure =
  (method: string) =>
  (cause: unknown): NodeRuntimeError =>
    errorCode(cause) === AUTH_REQUIRED
      ? makeNodeRuntimeError(
          "authentication_failed",
          `The agent answered '${method}' with: ${errorMessage(cause)}.`,
        )
      : makeNodeRuntimeError(
          "transport_failed",
          `The agent refused '${method}': ${errorMessage(cause)}.`,
        );

/** Process stdin as the web stream the SDK writes to. */
const inputStream = (input: ManagedProcessInput) =>
  new WritableStream<Uint8Array>({
    close: () => Effect.runPromise(Effect.ignore(input.close)),
    write: (chunk) => Effect.runPromise(input.write(chunk)),
  });

type Connection = ReturnType<ReturnType<typeof client>["connect"]>;

/** The connection's agent side, each call lifted into Effect. */
const peerOf = ({ agent, closed }: Connection): AcpPeer => ({
  closed: Effect.promise(() => closed),
  notifyCancel: (sessionId) =>
    Effect.tryPromise({
      catch: acpFailure("session/cancel"),
      try: () => agent.notify("session/cancel", { sessionId }),
    }),
  request: (method, parameters) =>
    Effect.tryPromise({
      catch: acpFailure(method),
      try: (signal) =>
        agent.request(method, parameters, { cancellationSignal: signal }),
    }),
  requestExtension: (method, parameters) =>
    Effect.tryPromise({
      catch: acpFailure(method),
      try: (signal) =>
        agent.request(method, parameters, { cancellationSignal: signal }),
    }),
});

/**
 * Connects the official ACP SDK's client side to one agent process. The
 * SDK's Promises stay in this module: each call returns an Effect, and each
 * handler runs as an Effect on a fiber the connection's scope owns. Closing
 * the scope closes the connection.
 */
export const connectAcpClient = Effect.fn("Acp.connect")(function* (
  process_: {
    readonly input: ManagedProcessInput;
    readonly output: Stream.Stream<Uint8Array, NodeRuntimeError>;
  },
  handlers: AcpClientHandlers,
): Effect.fn.Return<AcpPeer, never, Scope.Scope> {
  const run = yield* FiberSet.makeRuntimePromise();
  const connection = client({ name: "maia" })
    .onRequest("session/request_permission", ({ params, signal }) =>
      run(handlers.permission(params), { signal }),
    )
    .onNotification("session/update", ({ params }) =>
      run(handlers.update(params)),
    )
    .connect(
      ndJsonStream(
        inputStream(process_.input),
        Stream.toReadableStream(process_.output),
        { maxMessageBytes: MAX_MESSAGE_BYTES },
      ),
    );
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      connection.close();
    }),
  );
  return peerOf(connection);
});
