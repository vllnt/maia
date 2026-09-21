import {
  type LocalNodeOperationErrorCode,
  localNodeOperationErrorCodeSchema,
  MAIA_PROTOCOL_VERSION,
  type ProtocolError,
  protocolErrorEnvelopeSchema,
  type ProtocolRequestEnvelope,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
  type RuntimeParser,
} from "@maiaos/protocol";
import { Effect } from "effect";

import { localNodeRequestPayloadParser } from "./request-envelope-schema.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

export type CancellationSignal = AbortSignal;

export type TransportRequestOptions = {
  readonly signal?: CancellationSignal;
};

export type MaiaTransport = {
  readonly request: (
    envelope: ProtocolRequestEnvelope<unknown>,
    options?: TransportRequestOptions,
  ) => Promise<unknown>;
};

export type RuntimeSchema<TValue> = RuntimeParser<TValue>;

export type MaiaRequest<TInput, TOutput> = {
  readonly inputSchema: RuntimeSchema<TInput>;
  readonly messageId: string;
  readonly outputSchema: RuntimeSchema<TOutput>;
  readonly payload: TInput;
  readonly signal?: CancellationSignal;
};

export type MaiaClientErrorCode =
  | "cancelled"
  | "correlation_mismatch"
  | "invalid_request"
  | "invalid_response"
  | "remote_error"
  | "transport_failure"
  | LocalNodeOperationErrorCode;

export class MaiaClientError extends Error {
  public readonly code: MaiaClientErrorCode;
  public readonly remoteError?: ProtocolError;

  public constructor(
    code: MaiaClientErrorCode,
    message: string,
    options?: ErrorOptions & { readonly remoteError?: ProtocolError },
  ) {
    super(message, options);
    this.name = "MaiaClientError";
    this.code = code;
    this.remoteError = options?.remoteError;
  }
}

const uncertainMutation = (error: unknown, cancelledBeforeRequest: boolean) => {
  if (
    error instanceof MaiaClientError &&
    (error.code === "invalid_response" ||
      error.code === "correlation_mismatch" ||
      error.code === "transport_failure" ||
      (error.code === "cancelled" && !cancelledBeforeRequest))
  )
    return new MaiaClientError(
      "outcome_unknown",
      "The mutation result could not be verified. Reconcile the original command ID.",
    );
  return error;
};

// A rejected acknowledgement is not evidence that a mutation failed to commit.
export const verifiedMutation = <TResult>(
  operation: () => Promise<TResult>,
  options: LocalNodeRequestOptions,
): Promise<TResult> =>
  Effect.runPromise(
    Effect.suspend(() => {
      const cancelledBeforeRequest = options.signal?.aborted ?? false;
      return Effect.tryPromise({
        catch: (error) => uncertainMutation(error, cancelledBeforeRequest),
        try: operation,
      });
    }),
  );

export type MaiaClient = {
  readonly request: <TInput, TOutput>(
    request: MaiaRequest<TInput, TOutput>,
  ) => Promise<TOutput>;
};

const requireMatchingCorrelation = (
  response: { readonly correlationId?: string },
  requestMessageId: string,
): void => {
  if (response.correlationId !== requestMessageId) {
    throw new MaiaClientError(
      "correlation_mismatch",
      "The Maia response did not match the request message.",
    );
  }
};

const createRequestEnvelope = <TInput, TOutput>(
  request: MaiaRequest<TInput, TOutput>,
): ProtocolRequestEnvelope<TInput> => {
  try {
    const envelope = {
      kind: "request",
      messageId: request.messageId,
      payload: request.inputSchema.parse(request.payload),
      protocolVersion: MAIA_PROTOCOL_VERSION,
    } as const;
    protocolRequestEnvelopeSchema.parse(envelope);
    return envelope;
  } catch (error) {
    throw new MaiaClientError(
      "invalid_request",
      "The Maia request failed runtime validation.",
      { cause: error },
    );
  }
};

const parseSuccessResult = (
  rawResponse: unknown,
  requestMessageId: string,
): unknown => {
  try {
    const response = protocolSuccessEnvelopeSchema.parse(rawResponse);
    requireMatchingCorrelation(response, requestMessageId);
    return response.payload.result;
  } catch (error) {
    if (error instanceof MaiaClientError) throw error;
    throw new MaiaClientError(
      "invalid_response",
      "The Maia response envelope failed runtime validation.",
      { cause: error },
    );
  }
};

const parseOutput = <TOutput>(
  outputSchema: RuntimeSchema<TOutput>,
  output: unknown,
): TOutput => {
  try {
    return outputSchema.parse(output);
  } catch (error) {
    throw new MaiaClientError(
      "invalid_response",
      "The Maia response payload failed runtime validation.",
      { cause: error },
    );
  }
};

const rejectRemoteError = (
  rawResponse: unknown,
  requestMessageId: string,
): void => {
  const response = protocolErrorEnvelopeSchema.safeParse(rawResponse);
  if (!response.success) return;
  requireMatchingCorrelation(response.data, requestMessageId);
  const localCode = localNodeOperationErrorCodeSchema.safeParse(
    response.data.payload.error.code,
  );
  throw new MaiaClientError(
    localCode.success ? localCode.data : "remote_error",
    response.data.payload.error.message,
    { remoteError: response.data.payload.error },
  );
};

const requestTransport = async (
  transport: MaiaTransport,
  envelope: ProtocolRequestEnvelope<unknown>,
  signal?: CancellationSignal,
): Promise<unknown> => {
  if (signal?.aborted === true) {
    throw new MaiaClientError("cancelled", "The Maia request was cancelled.");
  }
  try {
    return await transport.request(
      envelope,
      signal === undefined ? undefined : { signal },
    );
  } catch (error) {
    if (error instanceof MaiaClientError) throw error;
    const cancelled = signal?.aborted ?? false;
    throw new MaiaClientError(
      cancelled ? "cancelled" : "transport_failure",
      cancelled
        ? "The Maia request was cancelled."
        : "The Maia transport request failed.",
      { cause: error },
    );
  }
};

const executeRequest = async <TInput, TOutput>(
  transport: MaiaTransport,
  request: MaiaRequest<TInput, TOutput>,
): Promise<TOutput> => {
  const requestEnvelope = createRequestEnvelope(request);
  const rawResponse = await requestTransport(
    transport,
    requestEnvelope,
    request.signal,
  );
  rejectRemoteError(rawResponse, request.messageId);
  return parseOutput(
    request.outputSchema,
    parseSuccessResult(rawResponse, request.messageId),
  );
};

export const createMaiaClient = (transport: MaiaTransport): MaiaClient => ({
  request: (request) => executeRequest(transport, request),
});

export const makeLocalNodeRequester =
  (client: MaiaClient): LocalNodeRequester =>
  (payload, outputSchema, { messageId, signal }: LocalNodeRequestOptions) =>
    client.request({
      inputSchema: localNodeRequestPayloadParser,
      messageId,
      outputSchema,
      payload,
      signal,
    });
