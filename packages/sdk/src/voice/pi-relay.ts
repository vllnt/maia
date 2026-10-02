import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "@maiaos/protocol/voice-pi-relay";

import {
  fromPromiseRequester,
  fromPromiseTransport,
  makeLocalNodeEffectRequester,
  toPromiseClient,
} from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError, type MaiaTransport } from "../request/index.js";

import { makeVoicePiRelayOperations } from "./effect.js";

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

export const makeVoicePiRelayClient = (
  request: LocalNodeRequester,
  invalidResponse: InvalidVoicePiRelayResponse,
): VoicePiRelayClient =>
  toPromiseClient<VoicePiRelayClient>(
    makeVoicePiRelayOperations(fromPromiseRequester(request), invalidResponse),
  );

const invalidVoicePiRelayResponse = (): never => {
  throw new MaiaClientError(
    "invalid_response",
    "The Pi voice relay response did not match the request.",
  );
};

export const createVoicePiRelayClient = (
  transport: MaiaTransport,
): VoicePiRelayClient =>
  toPromiseClient<VoicePiRelayClient>(
    makeVoicePiRelayOperations(
      makeLocalNodeEffectRequester(fromPromiseTransport(transport), false),
      invalidVoicePiRelayResponse,
    ),
  );
