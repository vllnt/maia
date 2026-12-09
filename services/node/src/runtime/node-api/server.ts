import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Socket } from "node:net";
import type { Duplex } from "node:stream";

import * as NodeWS from "@effect/platform-node-shared/NodeWS";
import {
  type ApprovalRespondParameters,
  type ApprovalRespondResult,
  COORDINATOR_TOOL_OPERATIONS,
  isReachBind,
  localNodeRequestChannel,
  MAX_NODE_API_BODY_BYTES,
  MAX_NODE_API_HEADER_BYTES,
  MAX_NODE_API_HEADER_COUNT,
  MAX_NODE_API_OBSERVATION_FRAME_BYTES,
  NODE_API_COORDINATOR_PRINCIPAL,
  NODE_API_HTTP_METHOD,
  NODE_API_INVOCATION_CREDENTIAL_HEADER,
  NODE_API_JSON_CONTENT_TYPE,
  NODE_API_LOOPBACK_HOST,
  NODE_API_MCP_PATH,
  NODE_API_OBSERVATION_PATH,
  NODE_API_OPERATION_PATH,
  NODE_API_PAIRING_SCHEME,
  NODE_API_PANEL_OBSERVATION_PATH,
  NODE_API_PANEL_OBSERVATION_TICKET_PATH,
  NODE_API_PANEL_OPERATION_PATH,
  NODE_API_PANEL_PATH,
  NODE_API_PANEL_SESSION_HEADER,
  NODE_API_PANEL_SESSION_PATH,
  NODE_API_PANEL_TICKET_PARAMETER,
  NODE_API_PRINCIPAL_HEADER,
  NODE_API_SESSION_CREDENTIAL_BYTES,
  NODE_API_SESSION_CREDENTIAL_SCHEME,
  NODE_API_WEBSOCKET_CLOSE_CODES,
  NODE_API_WEBSOCKET_PROTOCOL,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  protocolIncompatibility,
  ROUTINE_TRIGGER_HEADERS,
  ROUTINE_TRIGGER_PATH_PREFIX,
  type RoutineTriggerCall,
  type RoutineTriggerCallOutcome,
  SESSION_ROLE_DENIED_ERROR_CODE,
} from "@maiaos/protocol";
import {
  MAIA_FEATURE_OPERATIONS,
  type MaiaFeatureOperationDescriptor,
} from "@maiaos/protocol/feature-registry";
import { INVOCATION_ATTACHMENT_CREDENTIAL_BYTES } from "@maiaos/protocol/invocation-context-candidate";
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  type Scope,
  Semaphore,
} from "effect";

import {
  asNodeRuntimeError,
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
} from "../errors/index.js";

import {
  hasSafeHeaders,
  makeNodeApiHeaderDeadline,
  makeNodeApiPipelineRejectionHandler,
  readNodeApiHttpBody,
  rejectNodeApiUpgrade,
  singleHeader,
  takePendingPermit,
  withAdmission,
  withStreamAdmission,
  writeNodeApiHttpBody,
} from "./http/index.js";
import type { LoopbackPortStore } from "./loopback-port.js";
import { type BotMcpEndpoint, executeBotMcp } from "./mcp/index.js";
import {
  makeNodeApiObservationWebSocket,
  type NodeApiObservationInput,
  serveNodeApiObservation,
} from "./observation/index.js";
import {
  clearedPanelCookie,
  isPanelSecret,
  makePanelTickets,
  type NodeApiPanelInput,
  panelAssetHeaders,
  panelAssetPath,
  type PanelAuthority,
  panelAuthority,
  panelCookie,
  panelResponseHeaders,
  panelSessionCookie,
  panelSessionEnded,
  type PanelTickets,
} from "./panel/index.js";
import type { NodeApiReachBind } from "./reach-bind/index.js";
import {
  admitRequest,
  type AdmittedRequest,
  answeredIn,
  CallerOperations,
  invalidFrame,
  localNodeCredentialsMatch,
  localNodeErrorResponse,
  type LocalNodeRequestExecutor,
  makeCoordinatorApprovalRequestExecutor,
  type OperationAnswer,
  OPERATOR_CALLER,
  type PairingCredentialRequestExecutor,
  type ParsedRequest,
  protocolIncompatibleResponse,
  type SessionCredentialRequestExecutor,
  statusCode,
  withFaultWarning,
  withWorkerRole,
} from "./request/index.js";
import { makeNodeApiWorkers } from "./workers.js";

const GRACEFUL_CLOSE_DEADLINE = "7 seconds";
const FORCED_CLOSE_DEADLINE = "2 seconds";
const MAX_CONNECTIONS = 10;
// A socket past MAX_CONNECTIONS still reaches admission and gets a `saturated`
// answer. The listener drops a socket past this physical cap without one.
const MAX_SOCKETS = MAX_CONNECTIONS + 4;
// Observations must leave two connection slots for HTTP operations.
const MAX_OBSERVATIONS = MAX_CONNECTIONS - 2;
const MAX_NON_CONTROL = MAX_CONNECTIONS - 1;
// A private-network upgrade holds one of these until its subscription
// authenticates, and no connection or observation slot: the sockets past
// MAX_CONNECTIONS.
const MAX_PENDING_HANDSHAKES = MAX_SOCKETS - MAX_CONNECTIONS;
const BEARER_PREFIX = "Bearer ";
const SESSION_PREFIX = `${NODE_API_SESSION_CREDENTIAL_SCHEME} `;
const PAIRING_PREFIX = `${NODE_API_PAIRING_SCHEME} `;
// A pairing code or credential is 32 bytes in canonical base64url: 43 characters.
const PAIRING_SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/u;
const FEATURE_OPERATIONS: readonly MaiaFeatureOperationDescriptor[] =
  MAIA_FEATURE_OPERATIONS;
/** The operations a feature descriptor serves on loopback alone (D-230, D-340): access setup and every request that carries a secret value. */
const LOOPBACK_ONLY = FEATURE_OPERATIONS.filter(
  ({ projections }) => projections.loopbackOnly,
);
const LOOPBACK_ONLY_METHODS: ReadonlySet<string> = new Set(
  LOOPBACK_ONLY.map(({ method }) => method),
);
/** The loopback operations that act; the configured panel origin may still read. */
const LOOPBACK_ONLY_ACTIONS: ReadonlySet<string> = new Set(
  LOOPBACK_ONLY.filter(({ policy }) => policy.risk !== "read").map(
    ({ method }) => method,
  ),
);
/** The parameter naming the Session each coordinator tool changes, as its descriptor states it (D-340). */
const COORDINATOR_TARGETS: ReadonlyMap<string, "sessionId" | "turnId"> =
  new Map(
    FEATURE_OPERATIONS.flatMap(({ method, projections: { coordinator } }) =>
      coordinator === false || coordinator.target === undefined
        ? []
        : [[method, coordinator.target] as const],
    ),
  );
// Preserve a leading BOM for JSON rejection; never replace malformed bytes.
const bodyDecoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** What a listener passes to its observation sockets. */
type ObservedInput = Pick<
  NodeApiObservationInput,
  | "attach"
  | "cursorSigningKey"
  | "database"
  | "instanceId"
  | "localCredential"
  | "resolvePairedCredential"
>;

export type NodeApiServerInput = ObservedInput & {
  /** Requests a paired client authenticates with its one-time code or its credential; absent, they fail. */
  readonly executePairingRequest?: PairingCredentialRequestExecutor;
  readonly executeRequest: LocalNodeRequestExecutor;
  /** Requests a Session authenticates with its own credential; absent, they fail. */
  readonly executeSessionRequest?: SessionCredentialRequestExecutor;
  /** Signed calls a Routine's trigger authenticates with its own signature, never a bearer; absent, the trigger route refuses every call. */
  readonly executeTriggerCall?: (
    call: RoutineTriggerCall,
  ) => Effect.Effect<RoutineTriggerCallOutcome, NodeRuntimeError>;
  /**
   * Refuses a Session or turn the coordinator must not drive: one of a
   * host-authority Session. Absent, the coordinator may not change any Session
   * or turn.
   */
  readonly guardCoordinatedSession?: (
    target: CoordinatedTarget,
  ) => Effect.Effect<void, NodeRuntimeError>;
  /** Where the loopback listener keeps its port, so a restarted Node serves from the same origin; absent, every start takes a free port. */
  readonly loopbackPort?: LoopbackPortStore;
  /** The MCP endpoint of bot principals, on the loopback listener alone; absent, `/mcp` answers 404. */
  readonly mcp?: BotMcpEndpoint;
  /** The local web panel (#389), served on the loopback listener alone; absent, `/panel/` answers 404. */
  readonly panel?: NodeApiPanelInput;
  readonly requestForce: Effect.Effect<void>;
  readonly requestStop: Effect.Effect<void>;
  /** A coordinator's `approval.respond`, admitted by its Project's grant; without it the Node denies the coordinator that call. */
  readonly respondAsCoordinator?: (
    parameters: ApprovalRespondParameters,
  ) => Effect.Effect<ApprovalRespondResult, NodeRuntimeError>;
  /** Test seam: the versions served; absent, the supported window. */
  readonly supportedProtocolVersions?: readonly string[];
};

/** What a coordinator request changes: a Session, or a turn that resolves to its owning Session. */
export type CoordinatedTarget =
  { readonly sessionId: string } | { readonly turnId: string };

export type NodeApiServerResource = {
  readonly origin: string;
};

export const NODE_API_MAX_CONNECTIONS = MAX_CONNECTIONS;

/**
 * Where one listener binds. Loopback takes a free port, first trying the
 * `preferredPort` it served on before; a reach listener takes the
 * private-network address and admits the operator's bearer and nothing else.
 */
type ListenerBind = {
  readonly host: string;
  readonly port: number;
  readonly preferredPort?: number;
  readonly reach: boolean;
};

const LOOPBACK_BIND: ListenerBind = {
  host: NODE_API_LOOPBACK_HOST,
  port: 0,
  reach: false,
};

type RuntimeServer = {
  readonly httpServer: Server;
  readonly sockets: Set<Socket>;
  readonly webSockets: Set<NodeWS.WebSocket>;
  readonly webSocketServer: NodeWS.WebSocketServer;
};

type RequestRunner = (effect: Effect.Effect<void, unknown>) => unknown;

type RequestAdmission = {
  readonly awaitIdle: Effect.Effect<void>;
  readonly connections: Semaphore.Semaphore;
  readonly dropPipeline: (request: IncomingMessage, socket: Socket) => void;
  readonly forceTeardown: Effect.Effect<void>;
  readonly handshakes: Semaphore.Semaphore;
  readonly headers: Effect.Success<typeof makeNodeApiHeaderDeadline>;
  readonly nonControl: Semaphore.Semaphore;
  readonly observations: Semaphore.Semaphore;
  readonly panelTickets: PanelTickets;
  readonly run: RequestRunner;
  readonly unarySockets: WeakSet<Socket>;
};

type RequestContext = {
  readonly admission: RequestAdmission;
  readonly bind: ListenerBind;
  readonly input: NodeApiServerInput;
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
};

const hasNoBrowserAuthority = (request: IncomingMessage): boolean =>
  request.headers.origin === undefined &&
  request.headers.cookie === undefined &&
  request.headers["sec-fetch-site"] === undefined;

/** The socket's local address and the Host both name the listener's address, with the port of the socket that took the request, so each listener refuses the other's authority. */
const hasExpectedAuthority = (
  request: IncomingMessage,
  bind: ListenerBind,
): boolean => {
  const { localAddress, localPort } = request.socket;
  return (
    localAddress === bind.host &&
    localPort !== undefined &&
    singleHeader(request, "host") === `${bind.host}:${String(localPort)}`
  );
};

const hasJsonContentType = (request: IncomingMessage): boolean =>
  singleHeader(request, "content-type") === NODE_API_JSON_CONTENT_TYPE;

const bearerToken = (request: IncomingMessage): string | undefined => {
  const value = singleHeader(request, "authorization");
  return value?.startsWith(BEARER_PREFIX)
    ? value.slice(BEARER_PREFIX.length)
    : undefined;
};

const invocationCredential = (
  request: IncomingMessage,
): Uint8Array | undefined => {
  // Absence is optional; ambiguity must not discard an attachment restriction.
  if (
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] === undefined
  )
    return;
  const encoded = singleHeader(request, NODE_API_INVOCATION_CREDENTIAL_HEADER);
  if (encoded === undefined) {
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Node API Invocation attachment must occur exactly once.",
    );
  }
  const bytes = Buffer.from(encoded, "base64url");
  if (
    bytes.byteLength !== INVOCATION_ATTACHMENT_CREDENTIAL_BYTES ||
    bytes.toString("base64url") !== encoded
  ) {
    bytes.fill(0);
    throw makeNodeRuntimeError(
      "authentication_failed",
      "The Node API Invocation attachment is invalid.",
    );
  }
  return bytes;
};

const encodeHttpResponse = (value: unknown) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "internal_error",
        "The Node API response could not be encoded.",
      ),
    try: () => JSON.stringify(value),
  }).pipe(
    Effect.filterOrFail(
      (body) => Buffer.byteLength(body, "utf8") <= MAX_NODE_API_BODY_BYTES,
      () =>
        makeNodeRuntimeError(
          "frame_too_large",
          "The Node API response exceeds its body limit.",
        ),
    ),
  );

const writeJson = Effect.fn("NodeApiServer.writeJson")(function* (
  response: ServerResponse,
  value: unknown,
  status: number,
) {
  const body = yield* encodeHttpResponse(value);
  yield* Effect.sync(() => {
    response.statusCode = status;
    // Close unary responses so idle sockets cannot exhaust connection capacity.
    response.shouldKeepAlive = false;
    response.setHeader("cache-control", "no-store");
    response.setHeader("content-length", Buffer.byteLength(body, "utf8"));
    response.setHeader("content-type", NODE_API_JSON_CONTENT_TYPE);
    response.setHeader("cross-origin-resource-policy", "same-origin");
    response.setHeader("x-content-type-options", "nosniff");
  });
  yield* writeNodeApiHttpBody(response, body);
});

const writeError = (
  response: ServerResponse,
  error: NodeRuntimeError,
  correlationId?: string,
) =>
  writeJson(
    response,
    localNodeErrorResponse(error, correlationId),
    statusCode(error.code),
  );

const readJsonRequest = Effect.fn("NodeApiServer.readRequest")(function* (
  request: IncomingMessage,
) {
  const bytes = yield* readNodeApiHttpBody(request);
  return yield* Effect.try({
    catch: invalidFrame,
    try: () => JSON.parse(bodyDecoder.decode(bytes)) as unknown,
  });
});

const validateRequestHeaders = (
  request: IncomingMessage,
  bind: ListenerBind,
): Effect.Effect<void, NodeRuntimeError> => {
  if (!hasSafeHeaders(request)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_too_large",
        "The Node API request headers exceed their limits.",
      ),
    );
  }
  if (!hasExpectedAuthority(request, bind)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "The Node API Host authority is invalid.",
      ),
    );
  }
  if (!hasNoBrowserAuthority(request)) {
    return Effect.fail(
      makeNodeRuntimeError(
        "authentication_failed",
        "Browser-origin Node API requests are not admitted.",
      ),
    );
  }
  return Effect.void;
};

const validOperationRoute = (request: IncomingMessage): boolean =>
  request.method === NODE_API_HTTP_METHOD &&
  request.url === NODE_API_OPERATION_PATH &&
  hasJsonContentType(request);

const requireOperationRoute = (request: IncomingMessage) =>
  validOperationRoute(request)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The Node API operation route is invalid.",
        ),
      );

const requireBearer = (
  request: IncomingMessage,
): Effect.Effect<string, NodeRuntimeError> => {
  const token = bearerToken(request);
  return token === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "Node API bearer authentication is required.",
        ),
      )
    : Effect.succeed(token);
};

const readInvocationCredential = (request: IncomingMessage) =>
  Effect.try({
    catch: (error) =>
      asNodeRuntimeError(
        error,
        "authentication_failed",
        "The Node API Invocation attachment is invalid.",
      ),
    try: () => invocationCredential(request),
  });

const outcomeStatus = (
  outcome: Effect.Success<ReturnType<LocalNodeRequestExecutor>>,
): number =>
  outcome.response.payload.ok
    ? 200
    : statusCode(
        outcome.response.payload.error.code as NodeRuntimeError["code"],
      );

type RequestAuthentication =
  | {
      /** The panel authority the request matched: the Node's own origin, or the configured one a proxy forwards. */
      readonly authority: PanelAuthority["kind"];
      readonly key: string;
      readonly kind: "panel";
    }
  | { readonly credential: Uint8Array; readonly kind: "session" }
  | {
      readonly credential?: Uint8Array;
      readonly kind: "operator";
      readonly token: string;
    }
  | { readonly kind: "coordinator"; readonly token: string }
  | { readonly kind: "pairing"; readonly secret: string };

const coordinatorAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "A coordinator request carries the operator's bearer and nothing else.",
  );

/**
 * The coordinator mark appears once, with the exact value, and never beside
 * a Session credential or an Invocation attachment; anything else fails.
 */
const coordinatorMarked = (
  request: IncomingMessage,
): Effect.Effect<boolean, NodeRuntimeError> => {
  if (request.headersDistinct[NODE_API_PRINCIPAL_HEADER] === undefined)
    return Effect.succeed(false);
  return singleHeader(request, NODE_API_PRINCIPAL_HEADER) ===
    NODE_API_COORDINATOR_PRINCIPAL &&
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] === undefined
    ? Effect.succeed(true)
    : Effect.fail(coordinatorAuthenticationFailed());
};

/**
 * An external coordinator (`maia mcp`) reaches the coordinator tool
 * operations and no other: an approval answer where its Project grants it
 * (D-199), never an interaction answer or a confirmation, which stay with
 * a person.
 */
const coordinatorDenied = (method: string) =>
  makeNodeRuntimeError(
    SESSION_ROLE_DENIED_ERROR_CODE,
    `A coordinator cannot call ${method}; only a person can, from the CLI at a terminal or from Desktop.`,
  );

/**
 * The Session or turn a coordinator tool would change, named by the parameter
 * its descriptor states. The Node checks the owning Session's persisted mode
 * before it runs the request; an omitted optional parameter names none.
 */
const coordinatorDrivenTarget = ({
  method,
  parameters,
}: ParsedRequest["payload"]): CoordinatedTarget | undefined => {
  const target = COORDINATOR_TARGETS.get(method);
  const id: unknown =
    target === undefined ? undefined : Reflect.get(parameters, target);
  if (typeof id !== "string") return undefined;
  return target === "turnId" ? { turnId: id } : { sessionId: id };
};

const sessionAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API Session authentication failed.",
  );

/**
 * A Session's own credential stands alone: 32 bytes in canonical base64url,
 * and never beside an Invocation attachment.
 */
const sessionCredential = (
  request: IncomingMessage,
  encoded: string,
): Effect.Effect<Uint8Array, NodeRuntimeError> => {
  if (
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] !== undefined
  )
    return Effect.fail(sessionAuthenticationFailed());
  const bytes = Buffer.from(encoded, "base64url");
  if (
    bytes.byteLength === NODE_API_SESSION_CREDENTIAL_BYTES &&
    bytes.toString("base64url") === encoded
  )
    return Effect.succeed(bytes);
  bytes.fill(0);
  return Effect.fail(sessionAuthenticationFailed());
};

const pairingAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API pairing authentication failed.",
  );

/**
 * A pairing secret stands alone: 32 bytes in canonical base64url, and never
 * beside an Invocation attachment or a coordinator mark. The Node resolves it
 * against its stored digests after the body parses.
 */
const pairingSecret = (
  request: IncomingMessage,
  encoded: string,
): Effect.Effect<string, NodeRuntimeError> => {
  const stacked =
    request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] !==
      undefined ||
    request.headersDistinct[NODE_API_PRINCIPAL_HEADER] !== undefined;
  return !stacked &&
    PAIRING_SECRET_PATTERN.test(encoded) &&
    Buffer.from(encoded, "base64url").toString("base64url") === encoded
    ? Effect.succeed(encoded)
    : Effect.fail(pairingAuthenticationFailed());
};

/** The operator's bearer, as a person's request or, marked, a coordinator's. */
const authenticateBearer = Effect.fn("NodeApiServer.authenticateBearer")(
  function* (
    request: IncomingMessage,
    input: NodeApiServerInput,
    coordinator: boolean,
  ) {
    const token = yield* requireBearer(request);
    if (!localNodeCredentialsMatch(input.localCredential, token))
      return yield* Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "Node API bearer authentication failed.",
        ),
      );
    if (coordinator)
      return { kind: "coordinator", token } satisfies RequestAuthentication;
    const credential = yield* readInvocationCredential(request);
    return {
      ...(credential === undefined ? {} : { credential }),
      kind: "operator",
      token,
    } satisfies RequestAuthentication;
  },
);

/**
 * A private-network request carries the operator's bearer or a pairing secret
 * and nothing else: a Session credential, the coordinator mark and an
 * Invocation attachment serve processes on the Node's own host, so the reach
 * listener fails each one.
 */
const requireOperatorBearerAlone = (request: IncomingMessage) =>
  request.headersDistinct[NODE_API_PRINCIPAL_HEADER] === undefined &&
  request.headersDistinct[NODE_API_INVOCATION_CREDENTIAL_HEADER] ===
    undefined &&
  singleHeader(request, "authorization")?.startsWith(SESSION_PREFIX) !== true
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "A private-network request carries the operator's bearer or a pairing secret and nothing else.",
        ),
      );

/**
 * The registry's loopback operations come from the Node's own origin or over
 * SSH: a request on the reach listener runs none, and one through the panel's
 * configured origin may read but never widen where the Node listens, mint
 * access to it, carry a value in or act on its screen.
 */
const requireLoopbackForAccess = (
  bind: ListenerBind,
  authentication: RequestAuthentication,
  method: string,
) => {
  const refused = bind.reach
    ? LOOPBACK_ONLY_METHODS.has(method)
    : authentication.kind === "panel" &&
      authentication.authority !== "own" &&
      LOOPBACK_ONLY_ACTIONS.has(method);
  const where = bind.reach
    ? "on the private-network listener"
    : "through the panel's configured origin";
  return refused
    ? Effect.fail(
        makeNodeRuntimeError(
          SESSION_ROLE_DENIED_ERROR_CODE,
          `${method} is not served ${where}; run it from loopback or over SSH.`,
        ),
      )
    : Effect.void;
};

const authenticateRequest = Effect.fn("NodeApiServer.authenticate")(function* (
  request: IncomingMessage,
  input: NodeApiServerInput,
  bind: ListenerBind,
) {
  if (bind.reach) yield* requireOperatorBearerAlone(request);
  const authorization = singleHeader(request, "authorization");
  if (authorization?.startsWith(PAIRING_PREFIX) === true)
    return {
      kind: "pairing",
      secret: yield* pairingSecret(
        request,
        authorization.slice(PAIRING_PREFIX.length),
      ),
    } satisfies RequestAuthentication;
  const coordinator = yield* coordinatorMarked(request);
  if (authorization?.startsWith(SESSION_PREFIX) !== true)
    return yield* authenticateBearer(request, input, coordinator);
  if (coordinator) return yield* Effect.fail(coordinatorAuthenticationFailed());
  return {
    credential: yield* sessionCredential(
      request,
      authorization.slice(SESSION_PREFIX.length),
    ),
    kind: "session",
  } satisfies RequestAuthentication;
});

/** A coordinator reaches its tool operations alone; a driven Session passes the host-authority guard before any Node call. */
const executeCoordinatorTool = (
  context: RequestContext,
  token: string,
  request: ParsedRequest,
) => {
  const { payload } = request;
  if (
    payload.method === "session.create" &&
    payload.parameters.hostAuthority === true
  )
    return Effect.fail(coordinatorDenied("a host-authority session.create"));
  if (
    !(COORDINATOR_TOOL_OPERATIONS as readonly string[]).includes(payload.method)
  )
    return Effect.fail(coordinatorDenied(payload.method));
  const driven = coordinatorDrivenTarget(payload);
  const run = () =>
    context.input.executeRequest(withWorkerRole(request), token);
  if (driven === undefined) return run();
  const { guardCoordinatedSession } = context.input;
  return (
    guardCoordinatedSession === undefined
      ? Effect.fail(coordinatorDenied(payload.method))
      : guardCoordinatedSession(driven)
  ).pipe(Effect.flatMap(run));
};

/** A coordinator's answer to an approval runs under its Project's grant, never as a person's. */
const executeCoordinator = (
  context: RequestContext,
  token: string,
  request: ParsedRequest,
) => {
  const { method } = request.payload;
  if (method !== "approval.respond")
    return executeCoordinatorTool(context, token, request);
  const respond = context.input.respondAsCoordinator;
  return respond === undefined
    ? Effect.fail(coordinatorDenied(method))
    : makeCoordinatorApprovalRequestExecutor(respond)(request);
};

const executeAuthenticated = (
  context: RequestContext,
  authentication: RequestAuthentication,
  request: ParsedRequest,
) => {
  if (authentication.kind === "operator")
    return context.input
      .executeRequest(request, authentication.token, authentication.credential)
      .pipe(Effect.provideService(CallerOperations, OPERATOR_CALLER));
  if (authentication.kind === "coordinator")
    return executeCoordinator(context, authentication.token, request);
  if (authentication.kind === "pairing") {
    const executePairing = context.input.executePairingRequest;
    return executePairing === undefined
      ? Effect.fail(pairingAuthenticationFailed())
      : executePairing(request, authentication.secret);
  }
  if (authentication.kind === "panel") {
    const panel = context.input.panel;
    return panel === undefined
      ? Effect.fail(panelAuthenticationFailed())
      : panel.sessions.execute(request, authentication.key);
  }
  const execute = context.input.executeSessionRequest;
  return execute === undefined
    ? Effect.fail(sessionAuthenticationFailed())
    : execute(request, authentication.credential);
};

const executeParsedRequest = Effect.fn("NodeApiServer.executeParsed")(
  function* (
    context: RequestContext,
    authentication: RequestAuthentication,
    { protocolVersion, request }: AdmittedRequest,
  ) {
    // Operation handlers own post-dispatch interruption and reconciliation;
    // the transport must neither time them out nor mask scoped shutdown.
    const outcome = yield* executeAuthenticated(
      context,
      authentication,
      request,
    );
    const status = outcomeStatus(outcome);
    yield* writeJson(
      context.response,
      answeredIn(outcome.response, protocolVersion),
      status,
    );
    if (outcome.stop) yield* context.input.requestStop;
    const { payload } = outcome.response;
    const answer: OperationAnswer = payload.ok
      ? { status }
      : { code: payload.error.code, status };
    return answer;
  },
);

const dispatchParsedRequest = (
  context: RequestContext,
  authentication: RequestAuthentication,
  admitted: AdmittedRequest,
) => {
  const execute = executeParsedRequest(context, authentication, admitted);
  return localNodeRequestChannel(admitted.request.payload) === "control"
    ? execute
    : withAdmission(
        context.admission.nonControl,
        execute,
        Effect.fail(
          makeSaturatedError(
            "admission",
            "The Node API ordinary operation limit was reached.",
          ),
        ),
      );
};

/** Runs an admitted request and answers it; a typed failure answers as its error. */
const answerParsedRequest = (
  context: RequestContext,
  authentication: RequestAuthentication,
  admitted: AdmittedRequest,
) => {
  const { protocolVersion, request } = admitted;
  return requireLoopbackForAccess(
    context.bind,
    authentication,
    request.payload.method,
  ).pipe(
    Effect.andThen(dispatchParsedRequest(context, authentication, admitted)),
    Effect.catch((error) => {
      const status = statusCode(error.code);
      return writeJson(
        context.response,
        answeredIn(
          localNodeErrorResponse(error, request.messageId),
          protocolVersion,
        ),
        status,
      ).pipe(Effect.as<OperationAnswer>({ code: error.code, status }));
    }),
  );
};

/** Reads the request body; a client outside the protocol window gets the update prompt before any handler runs. */
const executeRequestBody = Effect.fn("NodeApiServer.executeRequestBody")(
  function* (context: RequestContext, authentication: RequestAuthentication) {
    const body = yield* readJsonRequest(context.request);
    const supported = context.input.supportedProtocolVersions;
    const incompatible = protocolIncompatibility(body, supported);
    if (incompatible !== undefined)
      return yield* writeJson(
        context.response,
        protocolIncompatibleResponse(incompatible),
        statusCode(PROTOCOL_INCOMPATIBLE_ERROR_CODE),
      );
    const admitted = yield* admitRequest(body, supported);
    yield* withFaultWarning(
      admitted.request,
      answerParsedRequest(context, authentication, admitted),
    );
  },
);

const executeOperation = Effect.fn("NodeApiServer.executeOperation")(function* (
  context: RequestContext,
) {
  yield* requireOperationRoute(context.request);
  const authentication = yield* authenticateRequest(
    context.request,
    context.input,
    context.bind,
  );
  yield* executeRequestBody(context, authentication).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        if ("credential" in authentication) authentication.credential?.fill(0);
      }),
    ),
  );
});

const TRIGGER_ID = /^trigger_[a-f0-9]{32}$/u;

/** The trigger a request path names, if it names one. */
const triggerRouteId = (url: string | undefined): string | undefined => {
  const id = url?.startsWith(ROUTINE_TRIGGER_PATH_PREFIX)
    ? url.slice(ROUTINE_TRIGGER_PATH_PREFIX.length)
    : undefined;
  return id !== undefined && TRIGGER_ID.test(id) ? id : undefined;
};

const refuseTriggerFrame = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "frame_invalid",
      "The trigger call route or headers are invalid.",
    ),
  );

const triggerNotServed = () =>
  Effect.fail(
    makeNodeRuntimeError(
      "resource_not_found",
      "This Node serves no signed triggers.",
    ),
  );

const ordinaryAdmissionFull = () =>
  Effect.fail(
    makeSaturatedError(
      "admission",
      "The Node API ordinary operation limit was reached.",
    ),
  );

/** A repeated idempotency key header would turn a deduplicated call into an undeduplicated one, so it refuses. */
const hasTriggerFrame = (request: IncomingMessage): boolean =>
  request.method === NODE_API_HTTP_METHOD &&
  hasJsonContentType(request) &&
  (request.headersDistinct[ROUTINE_TRIGGER_HEADERS.idempotencyKey]?.length ??
    0) <= 1;

/** One signed call as the socket and headers carry it; an absent header or address reads as empty, which the ingress refuses. */
const triggerCallOf = (
  request: IncomingMessage,
  triggerId: string,
  body: Buffer,
): RoutineTriggerCall => {
  const idempotencyKey = singleHeader(
    request,
    ROUTINE_TRIGGER_HEADERS.idempotencyKey,
  );
  return {
    body,
    ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    peer: request.socket.remoteAddress ?? "",
    signature: singleHeader(request, ROUTINE_TRIGGER_HEADERS.signature) ?? "",
    timestamp: singleHeader(request, ROUTINE_TRIGGER_HEADERS.timestamp) ?? "",
    triggerId,
  };
};

/**
 * Serves one signed trigger call. The signature authenticates it, so it takes
 * no bearer; the peer is the socket's address and the call takes an ordinary
 * admission slot. A Node that wires no ingress refuses too.
 */
const executeTrigger = Effect.fn("NodeApiServer.executeTrigger")(function* (
  context: RequestContext,
  triggerId: string,
) {
  const { admission, input, request, response } = context;
  const { executeTriggerCall: execute } = input;
  if (!hasTriggerFrame(request)) return yield* refuseTriggerFrame();
  if (execute === undefined) return yield* triggerNotServed();
  yield* withAdmission(
    admission.nonControl,
    Effect.gen(function* () {
      const body = yield* readNodeApiHttpBody(request);
      const outcome = yield* execute(triggerCallOf(request, triggerId, body));
      yield* writeJson(
        response,
        outcome,
        outcome.outcome === "fired" ? 202 : 200,
      );
    }),
    ordinaryAdmissionFull(),
  );
});

const panelAuthenticationFailed = () =>
  makeNodeRuntimeError(
    "authentication_failed",
    "Node API panel authentication failed.",
  );

/** The panel lives on the loopback listener alone; the private-network listener serves no `/panel/` route. */
const isPanelRequest = (request: IncomingMessage, bind: ListenerBind) =>
  !bind.reach && request.url?.startsWith(NODE_API_PANEL_PATH) === true;

/** What a panel request needs of its listener: the bind it took the request on and the panel's input. */
type PanelListener = Pick<RequestContext, "bind" | "input">;

/**
 * Every panel route keeps the exact host check (DNS rebinding). An API route
 * also needs the Origin of the same authority; a page or file admits a
 * navigation, which sends none, and a same-origin request.
 */
const validatePanelHeaders = (
  request: IncomingMessage,
  listener: PanelListener,
  originRequired: boolean,
): Effect.Effect<PanelAuthority, NodeRuntimeError> => {
  if (!hasSafeHeaders(request))
    return Effect.fail(
      makeNodeRuntimeError(
        "frame_too_large",
        "The Node API request headers exceed their limits.",
      ),
    );
  const authority = panelAuthority(request, {
    bindHost: listener.bind.host,
    configuredOrigin: listener.input.panel?.origin,
    originRequired,
  });
  return authority === undefined
    ? Effect.fail(
        makeNodeRuntimeError(
          "authentication_failed",
          "The panel admits requests from its own origin and host, or from its one configured origin, alone.",
        ),
      )
    : Effect.succeed(authority);
};

const requirePanel = (context: RequestContext) =>
  context.input.panel === undefined
    ? Effect.fail(panelAuthenticationFailed())
    : Effect.succeed(context.input.panel);

/**
 * Both factors, or nothing: the cookie a browser sends to `/panel/` alone,
 * and the session value the panel keeps in its origin's storage and sends as
 * a header. Either alone fails.
 */
const panelSessionKey = (context: RequestContext) =>
  Effect.flatMap(requirePanel(context), (panel) => {
    const cookie = panelCookie(context.request.headers.cookie);
    const session = singleHeader(
      context.request,
      NODE_API_PANEL_SESSION_HEADER,
    );
    return isPanelSecret(cookie) && isPanelSecret(session)
      ? Effect.succeed(panel.sessions.key(cookie, session))
      : Effect.fail(panelAuthenticationFailed());
  });

const requireJsonContentType = (request: IncomingMessage) =>
  hasJsonContentType(request)
    ? Effect.void
    : Effect.fail(
        makeNodeRuntimeError(
          "frame_invalid",
          "The panel request must be JSON.",
        ),
      );

/** `POST /panel/session`: redeems a one-time code, sets the cookie half and returns the header half. */
const panelSignIn = Effect.fn("NodeApiServer.panelSignIn")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  const panel = yield* requirePanel(context);
  yield* requireJsonContentType(context.request);
  const body = yield* readJsonRequest(context.request);
  const code: unknown =
    typeof body === "object" && body !== null
      ? Reflect.get(body, "code")
      : undefined;
  if (!isPanelSecret(code))
    return yield* Effect.fail(panelAuthenticationFailed());
  const { cookie, ...grant } = yield* panel.sessions.start(code);
  const setCookie = yield* panelSessionCookie(
    cookie,
    grant.expiresAt,
    authority.secure,
  );
  context.response.setHeader("set-cookie", setCookie);
  yield* writeJson(context.response, grant, 200);
});

/** `DELETE /panel/session`: signs out and revokes the session's pairing. */
const panelSignOut = Effect.fn("NodeApiServer.panelSignOut")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  const key = yield* panelSessionKey(context);
  const panel = yield* requirePanel(context);
  yield* panel.sessions.end(key);
  context.response.setHeader(
    "set-cookie",
    clearedPanelCookie(authority.secure),
  );
  yield* writeJson(context.response, { signedOut: true }, 200);
});

/** `POST /panel/api/operations`: the operation route's envelope and response, run with the session's role. */
const panelOperation = Effect.fn("NodeApiServer.panelOperation")(function* (
  context: RequestContext,
  authority: PanelAuthority,
) {
  yield* requireJsonContentType(context.request);
  const key = yield* panelSessionKey(context);
  yield* executeRequestBody(context, {
    authority: authority.kind,
    key,
    kind: "panel",
  });
});

/** `POST /panel/api/observation-ticket`: one ticket for one observation upgrade, within 30 seconds. */
const panelObservationTicket = Effect.fn("NodeApiServer.panelTicket")(
  function* (context: RequestContext) {
    const key = yield* panelSessionKey(context);
    const panel = yield* requirePanel(context);
    yield* panel.sessions.resolve(key);
    const issued = yield* context.admission.panelTickets.issue(key);
    yield* writeJson(context.response, issued, 200);
  },
);

const PANEL_ROUTES: ReadonlyMap<
  string,
  (
    context: RequestContext,
    authority: PanelAuthority,
  ) => Effect.Effect<void, NodeRuntimeError>
> = new Map([
  [`DELETE ${NODE_API_PANEL_SESSION_PATH}`, panelSignOut],
  [`POST ${NODE_API_PANEL_OBSERVATION_TICKET_PATH}`, panelObservationTicket],
  [`POST ${NODE_API_PANEL_OPERATION_PATH}`, panelOperation],
  [`POST ${NODE_API_PANEL_SESSION_PATH}`, panelSignIn],
]);

const writePanelBody = (
  response: ServerResponse,
  status: number,
  headers: readonly (readonly [string, string])[],
) =>
  Effect.fn("NodeApiServer.writePanel")(function* (body: string | Uint8Array) {
    yield* Effect.sync(() => {
      response.statusCode = status;
      response.shouldKeepAlive = false;
      headers.forEach(([name, value]) => {
        response.setHeader(name, value);
      });
    });
    yield* writeNodeApiHttpBody(response, body);
  });

const writePanelText = (
  response: ServerResponse,
  status: number,
  text: string,
) =>
  writePanelBody(
    response,
    status,
    panelResponseHeaders("text/plain; charset=utf-8", Buffer.byteLength(text)),
  )(text);

/** `GET /panel/…`: a file of the build; the Node refuses a path outside it before any read. */
const servePanelAsset = Effect.fn("NodeApiServer.panelAsset")(function* ({
  input: { panel },
  request: { method, url },
  response,
}: RequestContext) {
  if (method !== "GET")
    return yield* writePanelText(response, 405, "The panel serves GET alone.");
  const path = panelAssetPath(url ?? "");
  if (path === undefined)
    return yield* writePanelText(response, 400, "The panel path is invalid.");
  const found =
    panel === undefined
      ? ({ kind: "missing" } as const)
      : yield* panel.assets.read(path);
  if (found.kind === "missing")
    return yield* writePanelText(
      response,
      404,
      "The Maia panel is not installed on this Node.",
    );
  if (found.kind === "not_found")
    return yield* writePanelText(response, 404, "The panel has no such file.");
  yield* writePanelBody(
    response,
    200,
    panelAssetHeaders(path, found.body.byteLength),
  )(found.body);
});

const servePanel = Effect.fn("NodeApiServer.servePanel")(function* (
  context: RequestContext,
) {
  const { request } = context;
  const route = PANEL_ROUTES.get(
    `${request.method ?? ""} ${request.url ?? ""}`,
  );
  const authority = yield* validatePanelHeaders(
    request,
    context,
    route !== undefined,
  );
  // `withOrigin` says loopback and 127.0.0.1 for a request a reverse proxy
  // forwarded, so the matched authority tells that request from a local one.
  // The request span opens before the match, so the route's spans and logs
  // carry it instead.
  const matched = { panelAuthority: authority.kind };
  yield* (
    route === undefined ? servePanelAsset(context) : route(context, authority)
  ).pipe(Effect.annotateLogs(matched), Effect.annotateSpans(matched));
});

/** A bot's MCP call. */
const executeMcp = ({
  admission,
  bind,
  input,
  request,
  response,
}: RequestContext) =>
  executeBotMcp({
    admit: (work) =>
      withAdmission(admission.nonControl, work, ordinaryAdmissionFull()),
    bearer: bearerToken(request),
    endpoint: input.mcp,
    reach: bind.reach,
    request,
    response,
  });

/** An MCP call, an ordinary operation call, or a signed trigger call when the path names a trigger. */
const executeRoute = (context: RequestContext) => {
  if (context.request.url === NODE_API_MCP_PATH) return executeMcp(context);
  const triggerId = triggerRouteId(context.request.url);
  return triggerId === undefined
    ? executeOperation(context)
    : executeTrigger(context, triggerId);
};

/** Marks the logs and spans of a request with the listener that took it and its peer, so traces tell reach callers from local ones. */
const withOrigin = <TValue, TError, TRequirements>(
  effect: Effect.Effect<TValue, TError, TRequirements>,
  bind: ListenerBind,
  { socket }: IncomingMessage,
) => {
  const origin = {
    listener: bind.reach ? "reach" : "loopback",
    peer: socket.remoteAddress ?? "unknown",
  };
  return effect.pipe(Effect.annotateLogs(origin), Effect.annotateSpans(origin));
};

const handleRequest = (context: RequestContext) =>
  (isPanelRequest(context.request, context.bind)
    ? servePanel(context)
    : validateRequestHeaders(context.request, context.bind).pipe(
        Effect.andThen(() => executeRoute(context)),
      )
  ).pipe(
    Effect.catch((error) =>
      context.response.headersSent
        ? Effect.sync(() => context.response.destroy())
        : writeError(
            context.response,
            asNodeRuntimeError(
              error,
              "transport_failed",
              "The Node API request could not be served.",
            ),
          ),
    ),
    // Defects and interruption bypass typed error envelopes. Release the socket
    // without inventing an operation result or replacing the failed Effect.
    Effect.onError(() =>
      Effect.sync(() => {
        context.response.destroy();
      }),
    ),
    Effect.withSpan("maia.node.http.request", { root: true }),
    (effect) => withOrigin(effect, context.bind, context.request),
  );

const requestedWebSocketProtocols = (request: IncomingMessage): string[] =>
  (singleHeader(request, "sec-websocket-protocol") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);

const validateUpgrade = (
  request: IncomingMessage,
  bind: ListenerBind,
): boolean =>
  hasSafeHeaders(request) &&
  hasExpectedAuthority(request, bind) &&
  hasNoBrowserAuthority(request) &&
  request.method === "GET" &&
  request.url === NODE_API_OBSERVATION_PATH &&
  requestedWebSocketProtocols(request).includes(NODE_API_WEBSOCKET_PROTOCOL);

const beginHttpClose = (
  runtime: RuntimeServer,
  closed: Deferred.Deferred<true>,
): void => {
  if (!runtime.httpServer.listening) {
    Deferred.doneUnsafe(closed, Effect.succeed(true));
    return;
  }
  runtime.webSockets.forEach((socket) => {
    if (socket.readyState === NodeWS.WebSocket.OPEN) {
      socket.close(
        NODE_API_WEBSOCKET_CLOSE_CODES.serverShutdown,
        "server_shutdown",
      );
    }
  });
  runtime.httpServer.close((error) => {
    Deferred.doneUnsafe(
      closed,
      error === undefined
        ? Effect.succeed(true)
        : Effect.logError(
            "maia.node.http_close_failed",
            new Map<string, unknown>([["code", "transport_failed"]]),
          ).pipe(Effect.as(true)),
    );
  });
};

const forceNativeClose = (
  runtime: RuntimeServer,
  closed: Deferred.Deferred<true>,
) =>
  Effect.gen(function* () {
    yield* Effect.sync(() => {
      runtime.webSockets.forEach((socket) => {
        socket.terminate();
      });
      runtime.sockets.forEach((socket) => socket.destroy());
    });
    const forced = yield* Deferred.await(closed).pipe(
      Effect.timeoutOption(FORCED_CLOSE_DEADLINE),
    );
    if (Option.isNone(forced)) {
      yield* Effect.logError("maia.node.http_forced_close_deadline");
    }
  });

type ForceCloseRuntimeInput = {
  readonly closed: Deferred.Deferred<true>;
  readonly forceTeardown: Effect.Effect<void>;
  readonly requestForce: Effect.Effect<void>;
  readonly runtime: RuntimeServer;
};

const forceCloseRuntime = Effect.fn("NodeApiServer.forceClose")(function* (
  input: ForceCloseRuntimeInput,
) {
  // Force notification and native closure progress independently. Owned worker
  // teardown starts after both settle, preserving callback ownership.
  const [forceExit, nativeCloseExit] = yield* Effect.all(
    [
      input.requestForce.pipe(Effect.exit),
      forceNativeClose(input.runtime, input.closed).pipe(Effect.exit),
    ],
    { concurrency: "unbounded" },
  );
  const teardownExit = yield* input.forceTeardown.pipe(Effect.exit);
  const failureCauses: Cause.Cause<never>[] = [];
  if (Exit.isFailure(forceExit)) failureCauses.push(forceExit.cause);
  if (Exit.isFailure(nativeCloseExit))
    failureCauses.push(nativeCloseExit.cause);
  if (Exit.isFailure(teardownExit)) failureCauses.push(teardownExit.cause);
  const firstFailure = failureCauses[0];
  if (firstFailure !== undefined) {
    return yield* Effect.failCause(
      failureCauses
        .slice(1)
        .reduce(
          (combined, cause) => Cause.combine(combined, cause),
          firstFailure,
        ),
    );
  }
});

type CloseRuntimeInput = {
  readonly awaitIdle: Effect.Effect<void>;
  readonly forceTeardown: Effect.Effect<void>;
  readonly requestForce: Effect.Effect<void>;
  readonly runtime: RuntimeServer;
};

const closeRuntime = Effect.fn("NodeApiServer.close")(function* (
  input: CloseRuntimeInput,
) {
  const closed = yield* Deferred.make<true>();
  yield* Effect.sync(() => {
    beginHttpClose(input.runtime, closed);
  });
  // Disconnected callers can leave dispatched work behind after native close.
  // Both transport and owned fibers must drain within the same grace budget.
  const graceful = yield* Deferred.await(closed).pipe(
    Effect.andThen(input.awaitIdle),
    Effect.timeoutOption(GRACEFUL_CLOSE_DEADLINE),
  );
  if (Option.isSome(graceful)) return;
  yield* forceCloseRuntime({
    closed,
    forceTeardown: input.forceTeardown,
    requestForce: input.requestForce,
    runtime: input.runtime,
  });
});

type PortResume = (effect: Effect.Effect<number, NodeRuntimeError>) => void;

/**
 * Opens the listener. A bind with a `preferredPort` tries that port first.
 * When the port fails to bind, the listener binds its own port once more; any
 * other failure ends the start as before.
 */
class HttpListenerStartup {
  private fallbackPending = false;

  readonly onError = (error: Error): void => {
    this.cleanup();
    if (this.fallbackPending) {
      this.fallbackPending = false;
      this.listen(this.bind.port);
      return;
    }
    this.resume(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API listener could not start.",
        ),
      ),
    );
  };

  readonly onListening = (): void => {
    this.cleanup();
    const address = this.server.address();
    this.resume(
      address === null || typeof address === "string"
        ? Effect.fail(
            makeNodeRuntimeError(
              "transport_failed",
              "The Node API listener did not expose a TCP port.",
            ),
          )
        : Effect.succeed(address.port),
    );
  };

  constructor(
    private readonly server: Server,
    private readonly bind: ListenerBind,
    private readonly resume: PortResume,
  ) {}

  register(): Effect.Effect<unknown> {
    this.fallbackPending = this.bind.preferredPort !== undefined;
    this.listen(this.bind.preferredPort ?? this.bind.port);
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private listen(port: number): void {
    this.server.once("error", this.onError);
    this.server.once("listening", this.onListening);
    this.server.listen({ host: this.bind.host, port });
  }

  private cleanup(): void {
    this.server.off("error", this.onError);
    this.server.off("listening", this.onListening);
  }
}

const listenHttpServer = (
  server: Server,
  bind: ListenerBind,
): Effect.Effect<number, NodeRuntimeError> =>
  Effect.callback<number, NodeRuntimeError>((resume) =>
    new HttpListenerStartup(server, bind, resume).register(),
  );

const saturatedConnection = (response: ServerResponse) =>
  writeError(
    response,
    makeSaturatedError(
      "admission",
      "The Node API connection limit was reached.",
    ),
  );

const makeHttpHandler =
  (
    input: NodeApiServerInput,
    admission: RequestAdmission,
    bind: ListenerBind,
  ) =>
  (request: IncomingMessage, response: ServerResponse): void => {
    admission.headers.complete(request.socket);
    admission.unarySockets.add(request.socket);
    void admission.run(
      withAdmission(
        admission.connections,
        handleRequest({ admission, bind, input, request, response }),
        saturatedConnection(response),
      ),
    );
  };

type UpgradeRequest = {
  readonly head: Buffer;
  readonly request: IncomingMessage;
  readonly socket: Duplex;
};

type UpgradeResume = (
  effect: Effect.Effect<NodeWS.WebSocket, NodeRuntimeError>,
) => void;

class WebSocketUpgradeReceiver {
  private settled = false;

  constructor(
    private readonly server: NodeWS.WebSocketServer,
    private readonly upgrade: UpgradeRequest,
    private readonly resume: UpgradeResume,
  ) {}

  readonly onClose = (): void => {
    this.fail();
  };

  readonly onError = (error: Error): void => {
    this.fail(error);
  };

  register(): Effect.Effect<void> {
    this.upgrade.socket.once("close", this.onClose);
    this.upgrade.socket.once("error", this.onError);
    try {
      this.server.handleUpgrade(
        this.upgrade.request,
        this.upgrade.socket,
        this.upgrade.head,
        (webSocket) => {
          this.settle(Effect.succeed(webSocket));
        },
      );
    } catch (error) {
      this.fail(error);
    }
    return Effect.sync(() => {
      this.cleanup();
    });
  }

  private cleanup(): void {
    this.upgrade.socket.off("close", this.onClose);
    this.upgrade.socket.off("error", this.onError);
  }

  private fail(error?: unknown): void {
    this.settle(
      Effect.fail(
        asNodeRuntimeError(
          error,
          "transport_failed",
          "The Node API observation upgrade failed.",
        ),
      ),
    );
  }

  private settle(
    effect: Effect.Effect<NodeWS.WebSocket, NodeRuntimeError>,
  ): void {
    if (this.settled) return;
    this.settled = true;
    this.cleanup();
    this.resume(effect);
  }
}

const upgradeWebSocket = (
  server: NodeWS.WebSocketServer,
  upgrade: UpgradeRequest,
) =>
  Effect.callback<NodeWS.WebSocket, NodeRuntimeError>((resume) =>
    new WebSocketUpgradeReceiver(server, upgrade, resume).register(),
  );

const trackWebSocket = (
  socket: NodeWS.WebSocket,
  webSockets: Set<NodeWS.WebSocket>,
): void => {
  webSockets.add(socket);
  socket.once("close", () => {
    webSockets.delete(socket);
  });
};

type StreamAdmit = NonNullable<NodeApiObservationInput["admit"]>;

const observeWebSocket = (
  socket: NodeWS.WebSocket,
  context: UpgradeContext,
  admit: StreamAdmit | undefined,
) => {
  const { input, principalId, role, runtime } = context;
  trackWebSocket(socket, runtime.webSockets);
  return serveNodeApiObservation(socket, {
    ...(admit === undefined ? {} : { admit }),
    ...(input.attach === undefined ? {} : { attach: input.attach }),
    cursorSigningKey: input.cursorSigningKey,
    database: input.database,
    instanceId: input.instanceId,
    localCredential: input.localCredential,
    ...(principalId === undefined ? {} : { principalId }),
    resolvePairedCredential: input.resolvePairedCredential,
    ...(role === undefined ? {} : { role }),
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        runtime.webSockets.delete(socket);
        if (socket.readyState !== NodeWS.WebSocket.CLOSED) socket.terminate();
      }),
    ),
    Effect.withSpan("maia.node.websocket.observation", { root: true }),
  );
};

type UpgradeContext = {
  readonly admission: RequestAdmission;
  readonly bind: ListenerBind;
  readonly input: NodeApiServerInput;
  /** Whom the socket observes as, when not the operator's bearer: a panel session's own principal. */
  readonly principalId?: string;
  /** A panel socket's pairing role, which decides the streams it opens; absent, the operator's bearer. */
  readonly role?: "operator" | "reader";
  readonly runtime: RuntimeServer;
  /** A panel socket's session: when it ends, the socket closes. */
  readonly sessionEnded?: Effect.Effect<void>;
};

/** Closes the socket when its panel session ends, then lets the observation finish on the close. */
const closeWhenSessionEnds = (
  observe: Effect.Effect<void>,
  socket: NodeWS.WebSocket,
  sessionEnded: Effect.Effect<void> | undefined,
) =>
  sessionEnded === undefined
    ? observe
    : Effect.raceFirst(
        observe,
        sessionEnded.pipe(
          Effect.andThen(
            Effect.sync(() => {
              socket.close(
                NODE_API_WEBSOCKET_CLOSE_CODES.policyRevoked,
                "policy_revoked",
              );
            }),
          ),
          Effect.andThen(Effect.never),
        ),
      );

const observeUpgrade = (
  context: UpgradeContext,
  upgrade: UpgradeRequest,
  admit?: StreamAdmit,
) =>
  upgradeWebSocket(context.runtime.webSocketServer, upgrade).pipe(
    Effect.flatMap((webSocket) =>
      closeWhenSessionEnds(
        observeWebSocket(webSocket, context, admit),
        webSocket,
        context.sessionEnded,
      ),
    ),
  );

/** A pending permit alone until the subscription authenticates, then an established stream's slots. */
const admitHandshake = (context: UpgradeContext, upgrade: UpgradeRequest) =>
  Effect.gen(function* () {
    const pending = yield* takePendingPermit(context.admission.handshakes);
    if (!pending.held)
      return yield* rejectNodeApiUpgrade(
        upgrade.socket,
        400,
        "The Node API pending observation limit was reached.",
      );
    const admit: StreamAdmit = (stream) =>
      pending.release.pipe(
        Effect.andThen(
          withStreamAdmission(context.admission, Effect.as(stream, true), () =>
            Effect.succeed(false),
          ),
        ),
      );
    yield* withOrigin(
      observeUpgrade(context, upgrade, admit),
      context.bind,
      upgrade.request,
    );
  }).pipe(Effect.scoped);

/** Refuses an upgrade while the stream slots are full; a local loopback peer takes them at once. */
const admitUpgrade = (context: UpgradeContext, upgrade: UpgradeRequest) => {
  const refuse = (reason: string) =>
    rejectNodeApiUpgrade(upgrade.socket, 400, reason);
  if (!context.bind.reach)
    return withStreamAdmission(
      context.admission,
      withOrigin(
        observeUpgrade(context, upgrade),
        context.bind,
        upgrade.request,
      ),
      refuse,
    );
  return withStreamAdmission(
    context.admission,
    Effect.succeed(true),
    (reason) => refuse(reason).pipe(Effect.as(false)),
  ).pipe(
    Effect.flatMap((open) =>
      open ? admitHandshake(context, upgrade) : Effect.void,
    ),
  );
};

/** The ticket of a panel upgrade: the one query parameter, a 32-byte secret. */
const panelTicket = (url: string): string | undefined => {
  const query = url.slice(NODE_API_PANEL_OBSERVATION_PATH.length);
  if (!query.startsWith("?")) return undefined;
  const parameters = [...new URLSearchParams(query.slice(1))];
  const [name, value] = parameters[0] ?? [];
  return parameters.length === 1 &&
    name === NODE_API_PANEL_TICKET_PARAMETER &&
    isPanelSecret(value)
    ? value
    : undefined;
};

const isPanelUpgrade = (request: IncomingMessage, bind: ListenerBind) =>
  !bind.reach &&
  request.url?.startsWith(`${NODE_API_PANEL_OBSERVATION_PATH}?`) === true;

/** The upgrade's shape: the Host and Origin of one admitted authority, GET and the observation protocol. */
const validPanelUpgrade = (request: IncomingMessage, listener: PanelListener) =>
  hasSafeHeaders(request) &&
  panelAuthority(request, {
    bindHost: listener.bind.host,
    configuredOrigin: listener.input.panel?.origin,
    originRequired: true,
  }) !== undefined &&
  request.method === "GET" &&
  requestedWebSocketProtocols(request).includes(NODE_API_WEBSOCKET_PROTOCOL);

/** A panel session's principal: a digest of its store key, so a cursor names the session and never its key. */
const panelPrincipalId = (key: string) =>
  `principal_panel_${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;

/**
 * Spends the ticket. While the session it names still resolves, the upgrade
 * serves with the ticket as the subscribe frame's token and closes the
 * socket when that session ends.
 */
const panelTicketContext = (context: UpgradeContext, ticket: string) =>
  Effect.gen(function* () {
    const { database, panel } = context.input;
    const key = yield* context.admission.panelTickets.take(ticket);
    if (panel === undefined || key === undefined) return Option.none();
    const live = yield* Effect.option(panel.sessions.resolve(key));
    return Option.map(live, ({ role }): UpgradeContext => ({
      ...context,
      input: { ...context.input, localCredential: ticket },
      principalId: panelPrincipalId(key),
      role,
      sessionEnded: panelSessionEnded(
        database.observationCommits,
        panel.sessions,
        key,
      ),
    }));
  });

/**
 * A panel's observation upgrade spends its ticket; the subscribe frame then
 * presents the same ticket as its token, so the operator's bearer never
 * reaches the browser. The socket closes when the session ends.
 */
const admitPanelUpgrade = Effect.fn("NodeApiServer.admitPanelUpgrade")(
  function* (context: UpgradeContext, upgrade: UpgradeRequest) {
    const ticket = panelTicket(upgrade.request.url ?? "");
    if (ticket === undefined || !validPanelUpgrade(upgrade.request, context))
      return yield* rejectNodeApiUpgrade(
        upgrade.socket,
        400,
        "Invalid Node API panel observation upgrade.",
      );
    const admitted = yield* panelTicketContext(context, ticket);
    yield* Option.isSome(admitted)
      ? admitUpgrade(admitted.value, upgrade)
      : rejectNodeApiUpgrade(
          upgrade.socket,
          401,
          "The panel observation ticket is not valid.",
        );
  },
);

const handleUpgrade =
  (context: UpgradeContext) =>
  (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const { admission, bind } = context;
    admission.headers.complete(request.socket);
    // An upgrade must not bypass the unary limit or write ahead of its response.
    if (admission.unarySockets.has(request.socket)) {
      socket.pause();
      return;
    }
    if (isPanelUpgrade(request, bind)) {
      void admission.run(admitPanelUpgrade(context, { head, request, socket }));
      return;
    }
    if (!validateUpgrade(request, bind)) {
      void admission.run(
        rejectNodeApiUpgrade(
          socket,
          400,
          "Invalid Node API observation upgrade.",
        ),
      );
      return;
    }
    void admission.run(admitUpgrade(context, { head, request, socket }));
  };

const installRuntimeHandlers = (context: UpgradeContext) =>
  Effect.sync(() => {
    const { admission, runtime } = context;
    runtime.httpServer.on("connection", (socket) => {
      runtime.sockets.add(socket);
      socket.once("close", () => {
        runtime.sockets.delete(socket);
      });
      void admission.run(admission.headers.guard(socket));
    });
    runtime.httpServer.on("upgrade", handleUpgrade(context));
    runtime.httpServer.on("dropRequest", admission.dropPipeline);
    return runtime;
  });

const makeHttpServer = (
  input: NodeApiServerInput,
  admission: RequestAdmission,
  bind: ListenerBind,
): Server => {
  const server = createServer(
    {
      maxHeaderSize: MAX_NODE_API_HEADER_BYTES,
      requireHostHeader: true,
    },
    makeHttpHandler(input, admission, bind),
  );
  server.headersTimeout = 5000;
  server.maxConnections = MAX_SOCKETS;
  server.maxHeadersCount = MAX_NODE_API_HEADER_COUNT;
  // Later pipelined operations must not execute behind an undeliverable response.
  server.maxRequestsPerSocket = 1;
  server.requestTimeout = 5000;
  return server;
};

const makeWebSocketServer = (
  webSocketConstructor: typeof NodeWS.WebSocket,
): NodeWS.WebSocketServer =>
  new NodeWS.WebSocketServer({
    autoPong: false,
    clientTracking: false,
    handleProtocols: (protocols) =>
      protocols.has(NODE_API_WEBSOCKET_PROTOCOL)
        ? NODE_API_WEBSOCKET_PROTOCOL
        : false,
    maxPayload: MAX_NODE_API_OBSERVATION_FRAME_BYTES,
    noServer: true,
    perMessageDeflate: false,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- ws defines this constructor option name.
    WebSocket: webSocketConstructor,
  });

const makeAdmission = Effect.gen(function* () {
  const workers = yield* makeNodeApiWorkers;
  return {
    ...workers,
    connections: yield* Semaphore.make(MAX_CONNECTIONS),
    dropPipeline: yield* makeNodeApiPipelineRejectionHandler,
    handshakes: yield* Semaphore.make(MAX_PENDING_HANDSHAKES),
    headers: yield* makeNodeApiHeaderDeadline,
    nonControl: yield* Semaphore.make(MAX_NON_CONTROL),
    observations: yield* Semaphore.make(MAX_OBSERVATIONS),
    panelTickets: makePanelTickets(),
    unarySockets: new WeakSet<Socket>(),
  } satisfies RequestAdmission;
});

type ServedListener = NodeApiServerResource & { readonly port: number };

/** One listener with its own admission, so a flood on one never takes another's connection slots. */
const serve = Effect.fn("NodeApiServer.serve")(function* (
  input: NodeApiServerInput,
  bind: ListenerBind,
): Effect.fn.Return<ServedListener, NodeRuntimeError, Scope.Scope> {
  const admission = yield* makeAdmission;
  const runtime: RuntimeServer = {
    httpServer: makeHttpServer(input, admission, bind),
    sockets: new Set<Socket>(),
    webSockets: new Set<NodeWS.WebSocket>(),
    webSocketServer: makeWebSocketServer(
      yield* makeNodeApiObservationWebSocket,
    ),
  };
  yield* Effect.acquireRelease(
    installRuntimeHandlers({ admission, bind, input, runtime }),
    () =>
      closeRuntime({
        awaitIdle: admission.awaitIdle,
        forceTeardown: admission.forceTeardown,
        requestForce: input.requestForce,
        runtime,
      }),
  );
  const port = yield* listenHttpServer(runtime.httpServer, bind);
  return { origin: `http://${bind.host}:${String(port)}`, port };
});

/**
 * The loopback listener. It serves on the port it stored last time, so the
 * origin survives a restart. When another process holds that port, it serves
 * on a free one, says the origin changed and stores the new port. A stored
 * port that fails to bind never fails the start; a listener that cannot bind
 * any port still does.
 */
const acquire = Effect.fn("NodeApiServer.acquire")(function* (
  input: NodeApiServerInput,
) {
  const store = input.loopbackPort;
  const previous =
    store === undefined ? undefined : Option.getOrUndefined(yield* store.read);
  const server = yield* serve(input, {
    ...LOOPBACK_BIND,
    ...(previous === undefined ? {} : { preferredPort: previous }),
  });
  if (previous !== undefined && previous !== server.port) {
    yield* Effect.logWarning(
      "maia.node.origin_changed",
      new Map<string, unknown>([
        ["origin", server.origin],
        ["previousPort", previous],
      ]),
    );
  }
  if (store !== undefined && previous !== server.port) {
    yield* store.write(server.port);
  }
  yield* Effect.logInfo(
    "maia.node.http_ready",
    new Map<string, unknown>([["origin", server.origin]]),
  );
  return server;
});

/**
 * The private-network listener (D-230), a second scoped resource beside the
 * loopback one. A bind outside the policy fails before any socket opens. Closing
 * the scope closes the listener and never asks the Node to force-stop.
 */
const acquireReach = Effect.fn("NodeApiServer.acquireReach")(function* (
  input: NodeApiServerInput,
  reach: NodeApiReachBind,
) {
  if (!isReachBind(reach)) {
    return yield* Effect.fail(
      makeNodeRuntimeError(
        "configuration_invalid",
        "The Node API reach bind must be a private IPv4 address with a port from 1024 to 65535.",
      ),
    );
  }
  const server = yield* serve(
    { ...input, requestForce: Effect.void },
    { host: reach.address, port: reach.port, reach: true },
  );
  yield* Effect.logInfo("maia.node.reach_ready");
  return server;
});

export class NodeApiServer extends Context.Service<
  NodeApiServer,
  {
    readonly acquire: typeof acquire;
    readonly acquireReach: typeof acquireReach;
  }
>()("@maiaos/node/runtime/NodeApiServer") {
  static readonly layer = Layer.succeed(
    NodeApiServer,
    NodeApiServer.of({ acquire, acquireReach }),
  );
}
