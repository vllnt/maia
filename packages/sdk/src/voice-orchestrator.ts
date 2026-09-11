import {
  MAIA_PROTOCOL_VERSION,
  type ProtocolError,
  protocolErrorEnvelopeSchema,
  protocolIdentifierSchema,
  type ProtocolRequestEnvelope,
  protocolRequestEnvelopeSchema,
  protocolSuccessEnvelopeSchema,
} from "@maiaos/protocol";
import type {
  VoiceOrchestratorContextShowParameters,
  VoiceOrchestratorContextShowResult,
  VoiceOrchestratorToolCallParameters,
  VoiceOrchestratorToolCallResult,
} from "@maiaos/protocol/voice-orchestrator";
import {
  MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES,
  MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES,
  MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES,
} from "@maiaos/protocol/voice-orchestrator";

import { voiceWire } from "./voice-wire-schema.js";

export type VoiceOrchestratorRequestOptions = {
  readonly messageId: string;
  readonly signal?: AbortSignal;
};

export type VoiceOrchestratorTransport = {
  readonly request: (
    envelope: ProtocolRequestEnvelope<unknown>,
    options?: { readonly signal?: AbortSignal },
  ) => Promise<unknown>;
};

export type VoiceOrchestratorClient = {
  readonly callVoiceOrchestratorTool: (
    parameters: VoiceOrchestratorToolCallParameters,
    options: VoiceOrchestratorRequestOptions,
  ) => Promise<VoiceOrchestratorToolCallResult>;
  readonly showVoiceOrchestratorContext: (
    parameters: VoiceOrchestratorContextShowParameters,
    options: VoiceOrchestratorRequestOptions,
  ) => Promise<VoiceOrchestratorContextShowResult>;
};

export type VoiceOrchestratorClientErrorCode =
  | "cancelled"
  | "correlation_mismatch"
  | "deadline_exceeded"
  | "invalid_request"
  | "invalid_response"
  | "outcome_unknown"
  | "remote_error"
  | "saturated"
  | "transport_failure";

export class VoiceOrchestratorClientError extends Error {
  public readonly code: VoiceOrchestratorClientErrorCode;
  public readonly remoteError?: ProtocolError;

  public constructor(
    code: VoiceOrchestratorClientErrorCode,
    message: string,
    options?: ErrorOptions & { readonly remoteError?: ProtocolError },
  ) {
    super(message, options);
    this.name = "VoiceOrchestratorClientError";
    this.code = code;
    this.remoteError = options?.remoteError;
  }
}

const utf8 = new TextEncoder();
const objectWithin = (value: unknown, maximumBytes: number): boolean => {
  try {
    const encoded = JSON.stringify(value);
    return (
      encoded !== undefined && utf8.encode(encoded).byteLength <= maximumBytes
    );
  } catch {
    return false;
  }
};

const invalidRequest = (message: string, error?: unknown): never => {
  throw new VoiceOrchestratorClientError("invalid_request", message, {
    ...(error === undefined ? {} : { cause: error }),
  });
};

const invalidResponse = (message: string, error?: unknown): never => {
  throw new VoiceOrchestratorClientError("invalid_response", message, {
    ...(error === undefined ? {} : { cause: error }),
  });
};

const validateContextParameters = (
  parameters: VoiceOrchestratorContextShowParameters,
): VoiceOrchestratorContextShowParameters => {
  try {
    return voiceWire.orchestratorContextParameters(parameters);
  } catch (error) {
    return invalidRequest(
      "The voice orchestrator context input is invalid.",
      error,
    );
  }
};

const validateToolParameters = (
  parameters: VoiceOrchestratorToolCallParameters,
): VoiceOrchestratorToolCallParameters => {
  if (!objectWithin(parameters, MAX_VOICE_ORCHESTRATOR_TOOL_REQUEST_BYTES)) {
    return invalidRequest("The voice orchestrator tool input is invalid.");
  }
  try {
    const validated = voiceWire.orchestratorToolParameters(parameters);
    voiceWire.toolCall(validated.call);
    return validated;
  } catch (error) {
    return invalidRequest(
      "The voice orchestrator tool input is invalid.",
      error,
    );
  }
};

const parseRequestEnvelope = (
  messageId: string,
  payload: unknown,
): ProtocolRequestEnvelope<unknown> => {
  try {
    protocolIdentifierSchema.parse(messageId);
    return protocolRequestEnvelopeSchema.parse({
      kind: "request",
      messageId,
      payload,
      protocolVersion: MAIA_PROTOCOL_VERSION,
    });
  } catch (error) {
    return invalidRequest(
      "The Maia voice orchestrator request failed runtime validation.",
      error,
    );
  }
};

const requestTransport = async (
  transport: VoiceOrchestratorTransport,
  envelope: ProtocolRequestEnvelope<unknown>,
  signal?: AbortSignal,
): Promise<unknown> => {
  if (signal?.aborted === true) {
    throw new VoiceOrchestratorClientError(
      "cancelled",
      "The Maia voice orchestrator request was cancelled.",
    );
  }
  try {
    return await transport.request(
      envelope,
      signal === undefined ? undefined : { signal },
    );
  } catch (error) {
    if (error instanceof VoiceOrchestratorClientError) throw error;
    const cancelled = signal?.aborted ?? false;
    throw new VoiceOrchestratorClientError(
      cancelled ? "cancelled" : "transport_failure",
      cancelled
        ? "The Maia voice orchestrator request was cancelled."
        : "The Maia voice orchestrator transport request failed.",
      { cause: error },
    );
  }
};

const remoteErrorCode = (code: string): VoiceOrchestratorClientErrorCode =>
  code === "deadline_exceeded" ||
  code === "outcome_unknown" ||
  code === "saturated"
    ? code
    : "remote_error";

const rejectRemoteError = (rawResponse: unknown, messageId: string): void => {
  const remote = protocolErrorEnvelopeSchema.safeParse(rawResponse);
  if (!remote.success) return;
  if (remote.data.correlationId !== messageId) {
    throw new VoiceOrchestratorClientError(
      "correlation_mismatch",
      "The Maia voice orchestrator response did not match the request.",
    );
  }
  throw new VoiceOrchestratorClientError(
    remoteErrorCode(remote.data.payload.error.code),
    remote.data.payload.error.message,
    { remoteError: remote.data.payload.error },
  );
};

const parsePayload = (rawResponse: unknown, messageId: string): unknown => {
  rejectRemoteError(rawResponse, messageId);
  try {
    const response = protocolSuccessEnvelopeSchema.parse(rawResponse);
    if (response.correlationId !== messageId) {
      throw new VoiceOrchestratorClientError(
        "correlation_mismatch",
        "The Maia voice orchestrator response did not match the request.",
      );
    }
    return response.payload.result;
  } catch (error) {
    if (error instanceof VoiceOrchestratorClientError) throw error;
    return invalidResponse(
      "The Maia voice orchestrator response envelope is invalid.",
      error,
    );
  }
};

const parseContextResult = (
  raw: unknown,
): VoiceOrchestratorContextShowResult => {
  if (!objectWithin(raw, MAX_VOICE_ORCHESTRATOR_CONTEXT_BYTES)) {
    return invalidResponse("The voice orchestrator context output is invalid.");
  }
  try {
    return voiceWire.orchestratorContextResult(raw);
  } catch (error) {
    return invalidResponse(
      "The voice orchestrator context output is invalid.",
      error,
    );
  }
};

const parseToolResult = (raw: unknown): VoiceOrchestratorToolCallResult => {
  if (!objectWithin(raw, MAX_VOICE_ORCHESTRATOR_TOOL_OUTPUT_BYTES)) {
    return invalidResponse("The voice orchestrator tool output is invalid.");
  }
  try {
    const result = voiceWire.orchestratorToolResult(raw);
    if (
      result.modelResult.status === "rejected" &&
      utf8.encode(result.modelResult.error.message).byteLength >
        MAX_VOICE_ORCHESTRATOR_SAFE_MESSAGE_BYTES
    ) {
      return invalidResponse("The voice orchestrator tool output is invalid.");
    }
    return result;
  } catch (error) {
    return invalidResponse(
      "The voice orchestrator tool output is invalid.",
      error,
    );
  }
};

type RequestInput<TResult> = {
  readonly options: VoiceOrchestratorRequestOptions;
  readonly parse: (raw: unknown) => TResult;
  readonly payload: unknown;
};

const request = async <TResult>(
  transport: VoiceOrchestratorTransport,
  input: RequestInput<TResult>,
): Promise<TResult> => {
  const { options, parse, payload } = input;
  const envelope = parseRequestEnvelope(options.messageId, payload);
  const raw = await requestTransport(transport, envelope, options.signal);
  return parse(parsePayload(raw, options.messageId));
};

export const createVoiceOrchestratorClient = (
  transport: VoiceOrchestratorTransport,
): VoiceOrchestratorClient => ({
  callVoiceOrchestratorTool: async (rawParameters, options) => {
    const parameters = validateToolParameters(rawParameters);
    const result = await request(transport, {
      options,
      parse: parseToolResult,
      payload: { method: "voice.orchestrator.tool.call", parameters },
    });
    return result.scopeId === parameters.scopeId
      ? result
      : invalidResponse(
          "The voice orchestrator response did not match the request.",
        );
  },
  showVoiceOrchestratorContext: (rawParameters, options) => {
    const parameters = validateContextParameters(rawParameters);
    return request(transport, {
      options,
      parse: parseContextResult,
      payload: { method: "voice.orchestrator.context.show", parameters },
    });
  },
});
