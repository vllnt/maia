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
  MAX_TERMINAL_ACTIVE_LONG_POLLS_GLOBAL,
  PROTOCOL_INCOMPATIBLE_ERROR_CODE,
  type ProtocolIncompatibility,
} from "@maiaos/protocol";
import { Effect, Option, Semaphore } from "effect";

import {
  makeTurnAdmission,
  takeTurn,
  type TurnAdmission,
} from "../../admission/index.js";
import {
  makeNodeRuntimeError,
  makeSaturatedError,
  type NodeRuntimeError,
  type NodeRuntimeErrorCode,
  toProtocolError,
} from "../../errors/index.js";
/**
 * Six ordinary requests run at once. One that finds the six slots full waits
 * for its turn; the limit refused it at once before, and a page that reads
 * every Session of a person sends its reads together. Every operation waits
 * in the one line: a waiter keeps its place and its 3 seconds, and waiters
 * wake in the order they came, so waiting reads cannot keep a stop, a message
 * or an approval from its turn. A request that arrives at the instant a slot
 * is free may take it ahead of the line. At most 12 requests wait (twice
 * the slots: a read answers in under a second, so twelve get their turn well
 * inside the wait), each at most 3 seconds, inside the 5 seconds a client
 * gives a request. The limit still refuses a request past either bound
 * `saturated`, so 1,000 requests at once cost 6 running handlers and 12
 * waiting fibers for at most 3 seconds, and 982 refusals at once. The wait
 * ends before the handler starts: the handler sees the state of the moment it
 * runs, as for a request that came 3 seconds later. Some reads do work (a
 * plan, an inbox check, a registry refresh); each repeats without harm. The
 * wait shows as the `Admission.takeTurn` span.
 */
const ORDINARY_TURNS = { places: 12, slots: 6, wait: "3 seconds" } as const;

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
 * A response in the protocol version the client spoke, not the Node's current
 * one: a client on an older supported version decodes the versions of its own
 * window, so an answer in the newer one would fail as an invalid response.
 */
export const answeredIn = <
  TResponse extends { readonly protocolVersion: string },
>(
  response: TResponse,
  protocolVersion: string,
): Omit<TResponse, "protocolVersion"> & {
  readonly protocolVersion: string;
} => ({
  ...response,
  protocolVersion,
});

/** A body on a served version, read as the current protocol: its payload grammar is the current one until a version differs. */
export const asCurrentProtocol = (body: unknown): unknown =>
  typeof body === "object" && body !== null
    ? { ...body, protocolVersion: MAIA_PROTOCOL_VERSION }
    : body;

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

export const mutatingControlMethods = new Set<
  LocalNodeRequestPayload["method"]
>([
  "integration.apply.claude-code",
  "integration.apply.codex",
  "integration.remove.claude-code",
  "integration.remove.codex",
  "project.context.record",
  "project.instructions.change.confirm",
  "project.knowledge.add.commit",
  "project.knowledge.remove.confirm",
  "project.register",
  "session.archive",
  "session.background.cancel.confirm",
  "session.background.mark",
  "session.checkpoint.rewind.confirm",
  "session.create",
  "session.fork.confirm",
  "session.inbox.ack",
  "session.message.send",
  "session.resume",
  "session.setup.confirm",
  "session.spawn.confirm",
  "session.start",
  "session.stop",
  "session.switch.confirm",
  "terminal.create",
  "turn.send",
  "workspace.repository.attach",
]);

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

/**
 * A long poll: the request asks the Node to hold it, and sizes that hold to
 * its client deadline (up to 4 of the 5 seconds). A wait for a turn first
 * would pass the deadline, so the limit refuses a long poll at once, as
 * before. The registry has no field for a held request: the request's own
 * wait parameter is the rule, with no list of methods to keep. The protocol
 * spells that parameter two ways; a test walks every request schema and fails
 * on a wait parameter missing here.
 */
const WAIT_PARAMETERS = ["waitMilliseconds", "waitMs"] as const;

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
