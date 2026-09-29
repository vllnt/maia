import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "@maiaos/protocol/voice-pi-relay";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import {
  createMaiaClient,
  MaiaClientError,
  type MaiaTransport,
} from "../request/index.js";

import { voiceWire } from "./voice-wire-schema.js";

export type VoicePiRelayClient = {
  readonly previewVoiceToPi: (
    parameters: VoicePiRelayPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<VoicePiRelayPreviewResult>;
  readonly reconcileVoiceToPi: (
    parameters: VoicePiRelayReconcileParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<VoicePiRelayReconcileResult>;
  readonly relayVoiceToPi: (
    parameters: VoicePiRelayParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<VoicePiRelayResult>;
};

export type InvalidVoicePiRelayResponse = () => never;

type VoicePiRelayRequestContext = {
  readonly invalidResponse: InvalidVoicePiRelayResponse;
  readonly request: LocalNodeRequester;
};

const requestVoicePiRelayPreview = async (
  context: VoicePiRelayRequestContext,
  parameters: VoicePiRelayPreviewParameters,
  options: LocalNodeRequestOptions,
): Promise<VoicePiRelayPreviewResult> => {
  const validated = voiceWire.previewParameters(parameters);
  const result = await context.request(
    { method: "voice.pi.relay.preview", parameters: validated },
    {
      parse: (value) => voiceWire.previewResult(value),
    },
    options,
  );
  return result.commandId === parameters.commandId &&
    result.workspaceId === parameters.workspaceId &&
    result.workspaceRevision === parameters.expectedWorkspaceRevision &&
    result.contextRevision === parameters.expectedContextRevision
    ? result
    : context.invalidResponse();
};

const requestVoicePiRelayReconcile = async (
  context: VoicePiRelayRequestContext,
  parameters: VoicePiRelayReconcileParameters,
  options: LocalNodeRequestOptions,
): Promise<VoicePiRelayReconcileResult> => {
  const validated = voiceWire.reconcileParameters(parameters);
  const result = await context.request(
    { method: "voice.pi.relay.reconcile", parameters: validated },
    {
      parse: (value) => voiceWire.reconcileResult(value),
    },
    options,
  );
  return result.commandId === parameters.commandId
    ? result
    : context.invalidResponse();
};

const requestConfirmedVoicePiRelay = async (
  context: VoicePiRelayRequestContext,
  parameters: VoicePiRelayParameters,
  options: LocalNodeRequestOptions,
): Promise<VoicePiRelayResult> => {
  const validated = voiceWire.relayParameters(parameters);
  const result = await context.request(
    { method: "voice.pi.relay", parameters: validated },
    { parse: (value) => voiceWire.relayResult(value) },
    options,
  );
  return result.commandId === parameters.commandId &&
    result.workspaceId === parameters.workspaceId &&
    result.sessionId === parameters.sessionId &&
    result.workspaceRevision === parameters.expectedWorkspaceRevision &&
    result.contextRevision === parameters.expectedContextRevision
    ? result
    : context.invalidResponse();
};

export const makeVoicePiRelayClient = (
  request: LocalNodeRequester,
  invalidResponse: InvalidVoicePiRelayResponse,
): VoicePiRelayClient => {
  const context = { invalidResponse, request };
  return {
    previewVoiceToPi: (parameters, options) =>
      requestVoicePiRelayPreview(context, parameters, options),
    reconcileVoiceToPi: (parameters, options) =>
      requestVoicePiRelayReconcile(context, parameters, options),
    relayVoiceToPi: (parameters, options) =>
      requestConfirmedVoicePiRelay(context, parameters, options),
  };
};

const invalidVoicePiRelayResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Pi voice relay response did not match the request.",
  );
};

export const createVoicePiRelayClient = (
  transport: MaiaTransport,
): VoicePiRelayClient => {
  const client = createMaiaClient(transport);
  const request: LocalNodeRequester = (payload, outputSchema, options) =>
    client.request({
      inputSchema: { parse: () => payload },
      messageId: options.messageId,
      outputSchema,
      payload,
      signal: options.signal,
    });
  return makeVoicePiRelayClient(request, invalidVoicePiRelayResponse);
};
