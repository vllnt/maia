import {
  localNodeOperationErrorCodeSchema,
  type LocalNodeRequestPayload,
  MAIA_PROTOCOL_VERSION,
  protocolErrorEnvelopeSchema,
  type ProtocolRequestEnvelope,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
} from "@maiaos/protocol";
import * as Effect from "effect/Effect";

import { platformStoppedBeforeDispatch } from "./classify.js";
import { invalidRequestError, MaiaClientError } from "./client-error.js";
import { localNodeRequestPayloadParser } from "./envelope-schema.js";
import type {
  CancellationSignal,
  MaiaRequest,
  MaiaTransport,
  RuntimeSchema,
  TransportRequestOptions,
} from "./maia-client.js";
import type { LocalNodeRequester, LocalNodeRequestOptions } from "./options.js";
import {
  admitResumeClaim,
  releaseResumeClaim,
  resumeClaimAdmitted,
  UNSUPERVISED_RESUME_CLAIM,
} from "./resume-claim.js";

/**
 * Runs `use` with a fresh copy of `claim` that the request boundary admits
 * for the resume of `sessionId`, and ends the admission when `use` ends,
 * whatever its outcome. The supervised resume path alone calls this (D-236),
 * so the caller's own object, a cast and a copy all stay outside.
 */
export const withAdmittedResumeClaim = <
  TClaim extends object,
  TValue,
  TError,
  TRequirements,
>(
  claim: TClaim,
  sessionId: string,
  use: (admitted: TClaim) => Effect.Effect<TValue, TError, TRequirements>,
): Effect.Effect<TValue, TError, TRequirements> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const made = { ...claim };
      admitResumeClaim(made, sessionId);
      return made;
    }),
    use,
    (made) =>
      Effect.sync(() => {
        releaseResumeClaim(made);
      }),
  );

/** A transport whose requests are Effect values, so interruption reaches them. */
export type MaiaEffectTransport = {
  readonly request: (
    envelope: ProtocolRequestEnvelope<unknown>,
    options?: TransportRequestOptions,
  ) => Effect.Effect<unknown, MaiaClientError>;
};

/** One Local Node operation as an Effect; `TError` is the requester's failure. */
export type LocalNodeEffectRequester<TError = MaiaClientError> = <TOutput>(
  payload: LocalNodeRequestPayload,
  outputSchema: { readonly parse: (value: unknown) => TOutput },
  options: LocalNodeRequestOptions,
) => Effect.Effect<TOutput, TError>;

/** The Effect form of a Promise client: the same operations, failing with `TError`. */
export type EffectClient<TClient, TError = MaiaClientError> = {
  readonly [TName in keyof TClient]: TClient[TName] extends (
    ...arguments_: infer TArguments
  ) => Promise<infer TResult>
    ? (...arguments_: TArguments) => Effect.Effect<TResult, TError>
    : never;
};

const transportRequestError = (
  error: unknown,
  signal?: CancellationSignal,
): MaiaClientError => {
  if (error instanceof MaiaClientError) return error;
  const cancelled = signal?.aborted ?? false;
  return new MaiaClientError(
    cancelled ? "cancelled" : "transport_failure",
    cancelled
      ? "The Maia request was cancelled."
      : "The Maia transport request failed.",
    { cause: error },
  );
};

/** Lifts a Promise transport; a rejection that is not a MaiaClientError becomes a cancellation or a transport failure. */
export const fromPromiseTransport = (
  transport: MaiaTransport,
): MaiaEffectTransport => ({
  request: (envelope, options) =>
    Effect.tryPromise({
      catch: (error) => transportRequestError(error, options?.signal),
      try: () => transport.request(envelope, options),
    }),
});

/**
 * The validated envelope of one request. Every request the SDK sends passes
 * here, so this refuses a `session.resume` whose parent claim the supervised
 * path did not make (D-236).
 */
const createRequestEnvelope = <TInput, TOutput>(
  request: MaiaRequest<TInput, TOutput>,
): Effect.Effect<ProtocolRequestEnvelope<TInput>, MaiaClientError> =>
  Effect.try({
    catch: (error) => invalidRequestError("The Maia request", error),
    try: () => {
      const envelope = {
        kind: "request",
        messageId: request.messageId,
        payload: request.inputSchema.parse(request.payload),
        protocolVersion: MAIA_PROTOCOL_VERSION,
      } as const;
      protocolRequestEnvelopeSchema.parse(envelope);
      return envelope;
    },
  }).pipe(
    Effect.filterOrFail(
      ({ payload }) => resumeClaimAdmitted(payload, request.payload),
      () => new MaiaClientError("invalid_request", UNSUPERVISED_RESUME_CLAIM),
    ),
  );

const requireCorrelation = (
  response: { readonly correlationId?: string },
  requestMessageId: string,
  cause?: unknown,
): Effect.Effect<void, MaiaClientError> =>
  response.correlationId === requestMessageId
    ? Effect.void
    : Effect.fail(
        new MaiaClientError(
          "correlation_mismatch",
          "The Maia response did not match the request message.",
          cause === undefined ? undefined : { cause },
        ),
      );

const rejectRemoteError = (
  rawResponse: unknown,
  requestMessageId: string,
): Effect.Effect<void, MaiaClientError> => {
  const response = protocolErrorEnvelopeSchema.safeParse(rawResponse);
  if (!response.success) return Effect.void;
  const { error } = response.data.payload;
  // A parser can reject the frame before it reads the request ID. Keep the
  // refusal available to read operations that can retry a simpler request.
  const cause =
    error.code === "frame_invalid" && response.data.correlationId === undefined
      ? response.data
      : undefined;
  return requireCorrelation(response.data, requestMessageId, cause).pipe(
    Effect.andThen(
      Effect.suspend(() => {
        const localCode = localNodeOperationErrorCodeSchema.safeParse(
          error.code,
        );
        return Effect.fail(
          new MaiaClientError(
            localCode.success ? localCode.data : "remote_error",
            error.message,
            { remoteError: error },
          ),
        );
      }),
    ),
  );
};

const parseSuccessResult = (
  rawResponse: unknown,
  requestMessageId: string,
): Effect.Effect<unknown, MaiaClientError> =>
  Effect.try({
    catch: (error) =>
      new MaiaClientError(
        "invalid_response",
        "The Maia response envelope failed runtime validation.",
        { cause: error },
      ),
    try: () => protocolSuccessEnvelopeSchema.parse(rawResponse),
  }).pipe(
    Effect.tap((response) => requireCorrelation(response, requestMessageId)),
    Effect.map((response) => response.payload.result),
  );

const parseOutput = <TOutput>(
  outputSchema: RuntimeSchema<TOutput>,
  output: unknown,
): Effect.Effect<TOutput, MaiaClientError> =>
  Effect.try({
    catch: (error) =>
      new MaiaClientError(
        "invalid_response",
        "The Maia response payload failed runtime validation.",
        { cause: error },
      ),
    try: () => outputSchema.parse(output),
  });

const cancelledRequest = (): MaiaClientError =>
  new MaiaClientError("cancelled", "The Maia request was cancelled.");

/** Validates the request, sends it once and validates the correlated response. */
export const executeMaiaRequest = <TInput, TOutput>(
  transport: MaiaEffectTransport,
  request: MaiaRequest<TInput, TOutput>,
): Effect.Effect<TOutput, MaiaClientError> =>
  Effect.gen(function* () {
    const envelope = yield* createRequestEnvelope(request);
    const { messageId, outputSchema, signal } = request;
    if (signal?.aborted === true) return yield* Effect.fail(cancelledRequest());
    const rawResponse = yield* transport.request(
      envelope,
      signal === undefined ? undefined : { signal },
    );
    yield* rejectRemoteError(rawResponse, messageId);
    const output = yield* parseSuccessResult(rawResponse, messageId);
    return yield* parseOutput(outputSchema, output);
  });

/** The Local Node requester over a transport; each payload validates against the protocol registry unless the caller validates it. */
export const makeLocalNodeEffectRequester =
  (
    transport: MaiaEffectTransport,
    validatePayload = true,
  ): LocalNodeEffectRequester =>
  (payload, outputSchema, { messageId, signal }) =>
    executeMaiaRequest(transport, {
      inputSchema: validatePayload
        ? localNodeRequestPayloadParser
        : { parse: () => payload },
      messageId,
      outputSchema,
      payload,
      signal,
    });

/** Lifts a caller's Promise requester; its rejections pass unchanged. */
export const fromPromiseRequester =
  (request: LocalNodeRequester): LocalNodeEffectRequester<unknown> =>
  (payload, outputSchema, options) =>
    Effect.tryPromise({
      catch: (error) => error,
      try: () => request(payload, outputSchema, options),
    });

const uncertainMutation = <TError>(
  error: TError,
  cancelledBeforeRequest: boolean,
): MaiaClientError | TError =>
  error instanceof MaiaClientError &&
  !platformStoppedBeforeDispatch(error) &&
  (error.code === "invalid_response" ||
    error.code === "correlation_mismatch" ||
    error.code === "transport_failure" ||
    (error.code === "cancelled" && !cancelledBeforeRequest))
    ? new MaiaClientError(
        "outcome_unknown",
        "The mutation result could not be verified. Reconcile the original command ID.",
      )
    : error;

/** A rejected acknowledgement is not evidence that a mutation failed to commit. */
export const verifiedMutation = <TResult, TError>(
  mutation: Effect.Effect<TResult, TError>,
  options: LocalNodeRequestOptions,
): Effect.Effect<TResult, MaiaClientError | TError> =>
  Effect.suspend(() => {
    const cancelledBeforeRequest = options.signal?.aborted ?? false;
    return Effect.mapError(mutation, (error) =>
      uncertainMutation(error, cancelledBeforeRequest),
    );
  });

/**
 * Runs a caller's throwing response check. A MaiaClientError fails typed; any
 * other throw stays the caller's own, which the Promise facade rejects with.
 */
export const failInvalidResponse = (
  reject: () => never,
): Effect.Effect<never, MaiaClientError> =>
  Effect.suspend(() => {
    try {
      return reject();
    } catch (error) {
      return error instanceof MaiaClientError
        ? Effect.fail(error)
        : Effect.die(error);
    }
  });

type AnyOperation = (
  ...arguments_: readonly unknown[]
) => Effect.Effect<unknown, unknown>;

/**
 * The Promise facade of an Effect client: each call runs its operation once
 * and rejects with its failure unchanged.
 */
export const toPromiseClient = <TClient>(
  client: EffectClient<TClient, unknown>,
): TClient =>
  // The mapped entries keep every operation name and parameter list.
  Object.fromEntries(
    Object.entries<AnyOperation>(client).map(([name, operation]) => [
      name,
      (...arguments_: readonly unknown[]) =>
        Effect.runPromise(operation(...arguments_)),
    ]),
  ) as TClient;
