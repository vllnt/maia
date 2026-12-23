import { type TurnSendResult, turnSendResultSchema } from "@maiaos/protocol";
import {
  type VoiceManagedTurnConfirmParameters,
  voiceManagedTurnConfirmParametersSchema,
  type VoiceManagedTurnPreviewParameters,
  voiceManagedTurnPreviewParametersSchema,
  type VoiceManagedTurnPreviewResult,
  voiceManagedTurnPreviewResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import type {
  VoicePiRelayParameters,
  VoicePiRelayPreviewParameters,
  VoicePiRelayPreviewResult,
  VoicePiRelayReconcileParameters,
  VoicePiRelayReconcileResult,
  VoicePiRelayResult,
} from "@maiaos/protocol/voice-pi-relay";
import { Effect } from "effect";

import {
  type EffectClient,
  failInvalidResponse,
  type LocalNodeEffectRequester,
} from "../request/effect.js";
import type { LocalNodeRequestOptions } from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

import type { VoiceManagedTurnClient } from "./managed-turn/index.js";
import type {
  InvalidVoicePiRelayResponse,
  VoicePiRelayClient,
} from "./pi-relay.js";
import { voiceWire } from "./wire-schema.js";

const invalidManagedTurnResponse = () =>
  new MaiaClientError(
    "invalid_response",
    "The managed voice response did not match the request.",
  );
const validate = <T>(
  schema: { readonly parse: (value: unknown) => T },
  value: unknown,
) =>
  Effect.try({
    catch: () =>
      new MaiaClientError(
        "invalid_request",
        "The managed voice request is invalid.",
      ),
    try: () => schema.parse(value),
  });
/** A requester failure that is not a MaiaClientError reports an invalid response. */
const managedTurnFailure = (error: unknown) =>
  error instanceof MaiaClientError ? error : invalidManagedTurnResponse();
const matchesConfirmation = (
  result: TurnSendResult,
  parameters: VoiceManagedTurnConfirmParameters,
) =>
  result.turn.sessionId === parameters.sessionId &&
  result.receipt.commandId === parameters.confirmation.commandId &&
  result.receipt.method === "turn.send" &&
  result.receipt.target.id === result.turn.id &&
  result.receipt.target.type === "turn";
const matchesPreview = (
  result: VoiceManagedTurnPreviewResult,
  parameters: VoiceManagedTurnPreviewParameters,
) =>
  result.sessionId === parameters.sessionId &&
  result.projectId === parameters.projectId &&
  result.voiceSessionId === parameters.scopeId &&
  result.expectedSessionRevision === parameters.expectedSessionRevision &&
  result.turnInput === parameters.utterance.trim();

const confirmVoiceManagedTurn = (
  request: LocalNodeEffectRequester<unknown>,
  parameters: VoiceManagedTurnConfirmParameters,
  options: LocalNodeRequestOptions,
) =>
  Effect.gen(function* () {
    const validated = yield* validate(
      voiceManagedTurnConfirmParametersSchema,
      parameters,
    );
    const result = yield* request(
      { method: "voice.managed-turn.confirm", parameters: validated },
      turnSendResultSchema,
      options,
    ).pipe(Effect.mapError(managedTurnFailure));
    if (!matchesConfirmation(result, validated))
      return yield* Effect.fail(invalidManagedTurnResponse());
    return result;
  });
const previewVoiceManagedTurn = (
  request: LocalNodeEffectRequester<unknown>,
  parameters: VoiceManagedTurnPreviewParameters,
  options: LocalNodeRequestOptions,
) =>
  Effect.gen(function* () {
    const validated = yield* validate(
      voiceManagedTurnPreviewParametersSchema,
      parameters,
    );
    const result = yield* request(
      { method: "voice.managed-turn.preview", parameters: validated },
      voiceManagedTurnPreviewResultSchema,
      options,
    ).pipe(Effect.mapError(managedTurnFailure));
    if (!matchesPreview(result, validated))
      return yield* Effect.fail(invalidManagedTurnResponse());
    return result;
  });

export const makeVoiceManagedTurnOperations = (
  request: LocalNodeEffectRequester<unknown>,
): EffectClient<VoiceManagedTurnClient> => ({
  confirmVoiceManagedTurn: (parameters, options) =>
    confirmVoiceManagedTurn(request, parameters, options),
  previewVoiceManagedTurn: (parameters, options) =>
    previewVoiceManagedTurn(request, parameters, options),
});

type VoicePiRelayRequestContext<TError> = {
  readonly invalidResponse: InvalidVoicePiRelayResponse;
  readonly request: LocalNodeEffectRequester<TError>;
};

/** The result when its echo matches the request; the caller's rejection otherwise. */
const matchedRelayResult = <TResult>(
  context: VoicePiRelayRequestContext<unknown>,
  result: TResult,
  matches: boolean,
): Effect.Effect<TResult, MaiaClientError> =>
  matches
    ? Effect.succeed(result)
    : failInvalidResponse(context.invalidResponse);

const requestVoicePiRelayPreview = <TError>(
  context: VoicePiRelayRequestContext<TError>,
  parameters: VoicePiRelayPreviewParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<VoicePiRelayPreviewResult, MaiaClientError | TError> =>
  Effect.suspend(() =>
    context.request(
      {
        method: "voice.pi.relay.preview",
        parameters: voiceWire.previewParameters(parameters),
      },
      { parse: (value) => voiceWire.previewResult(value) },
      options,
    ),
  ).pipe(
    Effect.flatMap((result) =>
      matchedRelayResult(
        context,
        result,
        result.commandId === parameters.commandId &&
          result.workspaceId === parameters.workspaceId &&
          result.workspaceRevision === parameters.expectedWorkspaceRevision &&
          result.contextRevision === parameters.expectedContextRevision,
      ),
    ),
  );

const requestVoicePiRelayReconcile = <TError>(
  context: VoicePiRelayRequestContext<TError>,
  parameters: VoicePiRelayReconcileParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<VoicePiRelayReconcileResult, MaiaClientError | TError> =>
  Effect.suspend(() =>
    context.request(
      {
        method: "voice.pi.relay.reconcile",
        parameters: voiceWire.reconcileParameters(parameters),
      },
      { parse: (value) => voiceWire.reconcileResult(value) },
      options,
    ),
  ).pipe(
    Effect.flatMap((result) =>
      matchedRelayResult(
        context,
        result,
        result.commandId === parameters.commandId,
      ),
    ),
  );

const requestConfirmedVoicePiRelay = <TError>(
  context: VoicePiRelayRequestContext<TError>,
  parameters: VoicePiRelayParameters,
  options: LocalNodeRequestOptions,
): Effect.Effect<VoicePiRelayResult, MaiaClientError | TError> =>
  Effect.suspend(() =>
    context.request(
      {
        method: "voice.pi.relay",
        parameters: voiceWire.relayParameters(parameters),
      },
      { parse: (value) => voiceWire.relayResult(value) },
      options,
    ),
  ).pipe(
    Effect.flatMap((result) =>
      matchedRelayResult(
        context,
        result,
        result.commandId === parameters.commandId &&
          result.workspaceId === parameters.workspaceId &&
          result.sessionId === parameters.sessionId &&
          result.workspaceRevision === parameters.expectedWorkspaceRevision &&
          result.contextRevision === parameters.expectedContextRevision,
      ),
    ),
  );

export const makeVoicePiRelayOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
  invalidResponse: InvalidVoicePiRelayResponse,
): EffectClient<VoicePiRelayClient, MaiaClientError | TError> => {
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
