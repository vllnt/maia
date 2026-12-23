import { randomUUID } from "node:crypto";

import {
  type LocalNodeRequestChannel,
  localNodeRequestChannel,
  type LocalNodeRequestEnvelope,
  type LocalNodeRequestPayload,
  type LocalNodeResponseEnvelope,
  localNodeResponseEnvelopeSchema,
  type LocalNodeStatusResult,
  type LocalNodeSuccessResult,
  MAIA_PROTOCOL_VERSION,
  MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  type ProtocolIncompatibility,
} from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";

import {
  makeTurnAdmission,
  takeTurn,
  type TurnAdmission,
} from "../../../admission/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
  toProtocolError,
} from "../../../errors/index.js";

import {
  acceptsInvocationCredential,
  acceptsRequestOnChannel,
  type CompatibleNodeRequestExecutor,
  localNodeCredentialsMatch,
  type LocalNodeRequestOutcome,
  mutatingControlMethods,
  ORDINARY_TURNS,
  WAIT_PARAMETERS,
} from "./executor/index.js";
export {
  answeredIn,
  asCurrentProtocol,
  type CompatibleNodeRequestExecutor,
  type LocalNodeRequestExecutor,
  type LocalNodeRequestOutcome,
} from "./executor/index.js";
export { localNodeCredentialsMatch } from "./executor/index.js";
export { mutatingControlMethods } from "./executor/index.js";

export type NodeRequestExecutorInput = {
  readonly executeControlRequest: (
    request: Exclude<
      LocalNodeRequestPayload,
      { readonly method: "node.shutdown" | "node.status" }
    >,
    commandId: string,
    invocationCredential?: Uint8Array,
  ) => Effect.Effect<LocalNodeSuccessResult, NodeRuntimeError>;
  readonly localCredential: string;
  readonly status: (
    hostHealthDetail?: "pressure" | true,
  ) => Effect.Effect<LocalNodeStatusResult>;
};

type OrdinaryRequestAdmission = {
  readonly admission: TurnAdmission;
  readonly correlationId: string;
  readonly input: NodeRequestExecutorInput;
  readonly invocationCredential?: Uint8Array;
  readonly request: Exclude<
    LocalNodeRequestPayload,
    { readonly method: "node.shutdown" | "node.status" }
  >;
  readonly terminalWaits: Semaphore.Semaphore;
};

type AuthenticatedRequestContext = {
  readonly admission: TurnAdmission;
  readonly channel: LocalNodeRequestChannel;
  readonly input: NodeRequestExecutorInput;
  readonly request: LocalNodeRequestEnvelope;
  readonly terminalWaits: Semaphore.Semaphore;
};

const responseMetadata = (
  correlationId?: string,
  protocolVersion: string = MAIA_PROTOCOL_VERSION,
) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response" as const,
  messageId: `response_${randomUUID().replaceAll("-", "")}`,
  protocolVersion,
});

export const localNodeErrorResponse = (
  error: NodeRuntimeError,
  correlationId?: string,
): LocalNodeResponseEnvelope =>
  localNodeResponseEnvelopeSchema.parse({
    ...responseMetadata(correlationId),
    payload: {
      error: toProtocolError(error),
      ok: false,
    },
  });

/**
 * The refusal of a request on a protocol version this Node does not serve. It
 * speaks the version the client claimed, so a client on another build can read
 * the reason, and it answers the client's own message ID.
 */
export const protocolIncompatibleResponse = ({
  claimed,
  message,
  messageId,
}: ProtocolIncompatibility) => ({
  ...responseMetadata(messageId, claimed),
  payload: {
    error: toProtocolError(
      makeNodeRuntimeError(PROTOCOL_INCOMPATIBLE_ERROR_CODE, message),
    ),
    ok: false as const,
  },
});

export const statusResponse = Effect.fn("LocalServer.statusResponse")(
  function* (
    input: Pick<NodeRequestExecutorInput, "status">,
    correlationId: string,
    hostHealthDetail?: "pressure" | true,
  ): Effect.fn.Return<LocalNodeResponseEnvelope> {
    const status = yield* input.status(hostHealthDetail);
    const parsed = localNodeResponseEnvelopeSchema.safeParse({
      ...responseMetadata(correlationId),
      payload: { ok: true, result: status },
    });
    if (parsed.success) return parsed.data;
    return localNodeErrorResponse(
      makeNodeRuntimeError(
        "internal_error",
        "The local node status projection is invalid.",
      ),
      correlationId,
    );
  },
);

export const successResponse = (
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

const misdirectedRequest = (
  correlationId: string,
): LocalNodeRequestOutcome => ({
  rejected: "frame_invalid",
  response: localNodeErrorResponse(
    makeNodeRuntimeError(
      "frame_invalid",
      "The local IPC request is not admitted on this channel.",
    ),
    correlationId,
  ),
  stop: false,
});

const authenticationFailure = (
  correlationId: string,
): LocalNodeRequestOutcome => ({
  rejected: "authentication_failed",
  response: localNodeErrorResponse(
    makeNodeRuntimeError(
      "authentication_failed",
      "Local authentication failed.",
    ),
    correlationId,
  ),
  stop: false,
});

const saturatedRequest = (correlationId: string): LocalNodeRequestOutcome => ({
  rejected: "saturated",
  response: localNodeErrorResponse(
    makeSaturatedError("admission", "The local Maia node is saturated."),
    correlationId,
  ),
  stop: false,
});

const executeControlRequest = (context: OrdinaryRequestAdmission) =>
  context.input
    .executeControlRequest(
      context.request,
      context.correlationId,
      context.invocationCredential,
    )
    .pipe(
      Effect.map((result) => ({
        ...(mutatingControlMethods.has(context.request.method)
          ? { mutation: true as const }
          : {}),
        response: successResponse(result, context.correlationId),
        stop: false,
      })),
    );

const holdsItsRequest = ({ request }: OrdinaryRequestAdmission): boolean =>
  WAIT_PARAMETERS.some((parameter) => parameter in request.parameters);

const admitInTurn = (context: OrdinaryRequestAdmission) =>
  Effect.scoped(
    Effect.flatMap(takeTurn(context.admission), (admitted) =>
      admitted
        ? executeControlRequest(context)
        : Effect.succeed(saturatedRequest(context.correlationId)),
    ),
  );

const admitWithoutQueue = (
  semaphore: Semaphore.Semaphore,
  context: OrdinaryRequestAdmission,
) =>
  semaphore
    .withPermitsIfAvailable(1)(executeControlRequest(context))
    .pipe(
      Effect.map((admitted) =>
        Option.isSome(admitted)
          ? admitted.value
          : saturatedRequest(context.correlationId),
      ),
    );

const admitOrdinaryRequest = (context: OrdinaryRequestAdmission) => {
  if (context.request.method === "terminal.wait")
    return admitWithoutQueue(context.terminalWaits, context);
  return holdsItsRequest(context)
    ? admitWithoutQueue(context.admission.slots, context)
    : admitInTurn(context);
};

export const authenticatedStatusOutcome = (
  input: Pick<NodeRequestExecutorInput, "status">,
  correlationId: string,
  payload: LocalNodeRequestPayload,
): Effect.Effect<LocalNodeRequestOutcome> =>
  statusResponse(
    input,
    correlationId,
    payload.method === "node.status"
      ? payload.parameters.hostHealth
      : undefined,
  ).pipe(Effect.map((response) => ({ response, stop: false })));

const executeAuthenticatedRequest = (
  context: AuthenticatedRequestContext,
  invocationCredential?: Uint8Array,
): Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError> => {
  const { admission, channel, input, request, terminalWaits } = context;
  const { messageId: correlationId, payload } = request;
  if (!acceptsInvocationCredential(invocationCredential, payload.method))
    return Effect.succeed(authenticationFailure(correlationId));
  if (!acceptsRequestOnChannel(channel, payload))
    return Effect.succeed(misdirectedRequest(correlationId));
  if (payload.method === "node.status")
    return authenticatedStatusOutcome(input, correlationId, payload);
  if (payload.method === "node.shutdown")
    return Effect.succeed({
      response: shutdownResponse(correlationId),
      stop: true,
    });
  return admitOrdinaryRequest({
    admission,
    correlationId,
    input,
    ...(invocationCredential === undefined ? {} : { invocationCredential }),
    request: payload,
    terminalWaits,
  });
};

const withInvocationCredential = (
  context: AuthenticatedRequestContext,
  invocationCredential?: string | Uint8Array,
) => {
  if (invocationCredential === undefined)
    return executeAuthenticatedRequest(context);
  const credential =
    typeof invocationCredential === "string"
      ? Buffer.from(invocationCredential, "base64url")
      : Buffer.from(invocationCredential);
  return executeAuthenticatedRequest(context, credential).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        credential.fill(0);
      }),
    ),
  );
};

export const makeLocalNodeRequestExecutor = (
  input: NodeRequestExecutorInput,
): CompatibleNodeRequestExecutor => {
  const admission = makeTurnAdmission(ORDINARY_TURNS);
  const terminalWaits = Semaphore.makeUnsafe(
    MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  );
  return (
    ...[
      request,
      token,
      invocationCredential,
      channel,
    ]: Parameters<CompatibleNodeRequestExecutor>
  ) => {
    const context: AuthenticatedRequestContext = {
      admission,
      channel: channel ?? localNodeRequestChannel(request.payload),
      input,
      request,
      terminalWaits,
    };
    if (!localNodeCredentialsMatch(input.localCredential, token))
      return Effect.succeed(authenticationFailure(request.messageId));
    return withInvocationCredential(context, invocationCredential);
  };
};
