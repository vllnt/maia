import { randomUUID, timingSafeEqual } from "node:crypto";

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
} from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";

import {
  makeNodeRuntimeError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
} from "./errors.js";
const ORDINARY_REQUEST_LIMIT = 6;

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
  readonly status: () => Effect.Effect<LocalNodeStatusResult>;
};

export type LocalNodeRequestOutcome = {
  readonly mutation?: boolean;
  readonly rejected?: NodeRuntimeErrorCode;
  readonly response: LocalNodeResponseEnvelope;
  readonly stop: boolean;
};

export type LocalNodeRequestExecutor = (
  ...input: [
    request: LocalNodeRequestEnvelope,
    token: string,
    invocationCredential?: Uint8Array,
    channel?: LocalNodeRequestChannel,
  ]
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

export type CompatibleNodeRequestExecutor = (
  ...input: [
    request: LocalNodeRequestEnvelope,
    token: string,
    invocationCredential?: string | Uint8Array,
    channel?: LocalNodeRequestChannel,
  ]
) => Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError>;

type RequestAdmission = {
  readonly ordinary: Semaphore.Semaphore;
};

type OrdinaryRequestAdmission = {
  readonly admission: RequestAdmission;
  readonly correlationId: string;
  readonly input: NodeRequestExecutorInput;
  readonly invocationCredential?: Uint8Array;
  readonly request: Exclude<
    LocalNodeRequestPayload,
    { readonly method: "node.shutdown" | "node.status" }
  >;
};

type AuthenticatedRequestContext = {
  readonly admission: RequestAdmission;
  readonly channel: LocalNodeRequestChannel;
  readonly input: NodeRequestExecutorInput;
  readonly request: LocalNodeRequestEnvelope;
};

const responseMetadata = (correlationId?: string) => ({
  ...(correlationId === undefined ? {} : { correlationId }),
  kind: "response" as const,
  messageId: `response_${randomUUID().replaceAll("-", "")}`,
  protocolVersion: MAIA_PROTOCOL_VERSION,
});

export const localNodeErrorResponse = (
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

export const localNodeCredentialsMatch = (
  expected: string,
  provided: string,
): boolean => {
  const expectedBytes = Buffer.from(expected, "utf8");
  const providedBytes = Buffer.from(provided, "utf8");

  return (
    expectedBytes.byteLength === providedBytes.byteLength &&
    timingSafeEqual(expectedBytes, providedBytes)
  );
};

const statusResponse = Effect.fn("LocalServer.statusResponse")(function* (
  input: NodeRequestExecutorInput,
  correlationId: string,
): Effect.fn.Return<LocalNodeResponseEnvelope> {
  const status = yield* input.status();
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
    makeNodeRuntimeError(
      "saturated",
      "The local Maia node is saturated.",
      true,
    ),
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
        ...(context.request.method === "integration.apply.claude-code" ||
        context.request.method === "integration.apply.codex" ||
        context.request.method === "integration.remove.claude-code" ||
        context.request.method === "integration.remove.codex" ||
        context.request.method === "project.context.record" ||
        context.request.method === "project.register" ||
        context.request.method === "session.inbox.ack" ||
        context.request.method === "session.message.send" ||
        context.request.method === "session.create" ||
        context.request.method === "session.spawn" ||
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

const acceptsRequestOnChannel = (
  channel: LocalNodeRequestChannel,
  request: LocalNodeRequestPayload,
): boolean =>
  channel === "ordinary" || localNodeRequestChannel(request) === "control";

const authenticatedStatusOutcome = (
  input: NodeRequestExecutorInput,
  correlationId: string,
): Effect.Effect<LocalNodeRequestOutcome> =>
  statusResponse(input, correlationId).pipe(
    Effect.map((response) => ({ response, stop: false })),
  );

const executeAuthenticatedRequest = (
  context: AuthenticatedRequestContext,
  invocationCredential?: Uint8Array,
): Effect.Effect<LocalNodeRequestOutcome, NodeRuntimeError> => {
  const { admission, channel, input, request } = context;
  const correlationId = request.messageId;
  if (
    !acceptsInvocationCredential(invocationCredential, request.payload.method)
  )
    return Effect.succeed(authenticationFailure(correlationId));
  if (!acceptsRequestOnChannel(channel, request.payload))
    return Effect.succeed(misdirectedRequest(correlationId));
  if (request.payload.method === "node.status")
    return authenticatedStatusOutcome(input, correlationId);
  if (request.payload.method === "node.shutdown")
    return Effect.succeed({
      response: shutdownResponse(correlationId),
      stop: true,
    });
  return admitOrdinaryRequest({
    admission,
    correlationId,
    input,
    ...(invocationCredential === undefined ? {} : { invocationCredential }),
    request: request.payload,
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
  const admission: RequestAdmission = {
    ordinary: Semaphore.makeUnsafe(ORDINARY_REQUEST_LIMIT),
  };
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
    };
    if (!localNodeCredentialsMatch(input.localCredential, token))
      return Effect.succeed(authenticationFailure(request.messageId));
    return withInvocationCredential(context, invocationCredential);
  };
};
