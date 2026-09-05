import {
  type VoicePiRelayParameters,
  type VoicePiRelayPreviewParameters,
  type VoicePiRelayPreviewResult,
  voicePiRelayPreviewResultSchema,
  type VoicePiRelayReconcileParameters,
  type VoicePiRelayReconcileResult,
  voicePiRelayReconcileResultSchema,
  type VoicePiRelayResult,
  voicePiRelayResultSchema,
} from "@maiaos/protocol";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "./request-options.js";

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
  const result = await context.request(
    { method: "voice.pi.relay.preview", parameters },
    voicePiRelayPreviewResultSchema,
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
  const result = await context.request(
    { method: "voice.pi.relay.reconcile", parameters },
    voicePiRelayReconcileResultSchema,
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
  const result = await context.request(
    { method: "voice.pi.relay", parameters },
    voicePiRelayResultSchema,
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
