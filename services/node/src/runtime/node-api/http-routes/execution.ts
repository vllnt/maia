import {
  COORDINATOR_TOOL_OPERATIONS,
  localNodeRequestChannel,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  protocolIncompatibility,
} from "@maiaos/protocol";
import { Effect, Option } from "effect";

import { makeSaturatedError } from "../../errors/index.js";
import { racePeerDisconnect, withNonControlAdmission } from "../http/index.js";
import {
  admitRequest,
  type AdmittedRequest,
  answeredIn,
  CallerOperations,
  localNodeErrorResponse,
  makeCoordinatorApprovalRequestExecutor,
  type OperationAnswer,
  OPERATOR_CALLER,
  type ParsedRequest,
  protocolIncompatibleResponse,
  statusCode,
  withFaultWarning,
  withWorkerRole,
} from "../request/index.js";

import {
  authenticateRequest,
  coordinatorDenied,
  coordinatorDrivenTarget,
  pairingAuthenticationFailed,
  panelAuthenticationFailed,
  type RequestAuthentication,
  requireLoopbackForAccess,
  sessionAuthenticationFailed,
} from "./authentication.js";
import type { RequestContext } from "./context.js";
import {
  outcomeStatus,
  readJsonRequest,
  requireOperationRoute,
  writeJson,
} from "./wire.js";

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
    const executed = executeAuthenticated(context, authentication, request);
    const settled =
      request.payload.method === "terminal.wait"
        ? yield* racePeerDisconnect(context.request, context.response, executed)
        : Option.some(yield* executed);
    if (Option.isNone(settled)) return { status: 499 };
    const outcome = settled.value;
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
    : withNonControlAdmission(
        context.admission,
        admitted.request.payload.method === "terminal.wait",
        {
          operation: execute,
          saturated: (reason) =>
            Effect.fail(makeSaturatedError("admission", reason)),
        },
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
export const executeRequestBody = Effect.fn("NodeApiServer.executeRequestBody")(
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

export const executeOperation = Effect.fn("NodeApiServer.executeOperation")(
  function* (context: RequestContext) {
    yield* requireOperationRoute(context.request);
    const authentication = yield* authenticateRequest(
      context.request,
      context.input,
      context.bind,
    );
    yield* executeRequestBody(context, authentication).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if ("credential" in authentication)
            authentication.credential?.fill(0);
        }),
      ),
    );
  },
);
