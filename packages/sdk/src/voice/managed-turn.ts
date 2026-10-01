import { type TurnSendResult, turnSendResultSchema } from "@maiaos/protocol";
import {
  type VoiceManagedTurnConfirmParameters,
  voiceManagedTurnConfirmParametersSchema,
  type VoiceManagedTurnPreviewParameters,
  voiceManagedTurnPreviewParametersSchema,
  type VoiceManagedTurnPreviewResult,
  voiceManagedTurnPreviewResultSchema,
} from "@maiaos/protocol/voice-orchestrator";
import { Effect } from "effect";

import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";
import { MaiaClientError } from "../request/index.js";

export type VoiceManagedTurnClient = {
  readonly confirmVoiceManagedTurn: (
    parameters: VoiceManagedTurnConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TurnSendResult>;
  readonly previewVoiceManagedTurn: (
    parameters: VoiceManagedTurnPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<VoiceManagedTurnPreviewResult>;
};

const invalidResponse = () =>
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
// LocalNodeRequester is the existing Promise transport boundary; orchestration stays in Effect.
const transportFailure = (error: unknown) =>
  error instanceof MaiaClientError ? error : invalidResponse();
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
  request: LocalNodeRequester,
  parameters: VoiceManagedTurnConfirmParameters,
  options: LocalNodeRequestOptions,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const validated = yield* validate(
        voiceManagedTurnConfirmParametersSchema,
        parameters,
      );
      const result = yield* Effect.tryPromise({
        catch: transportFailure,
        try: () =>
          request(
            { method: "voice.managed-turn.confirm", parameters: validated },
            turnSendResultSchema,
            options,
          ),
      });
      if (!matchesConfirmation(result, validated))
        return yield* Effect.fail(invalidResponse());
      return result;
    }),
  );
const previewVoiceManagedTurn = (
  request: LocalNodeRequester,
  parameters: VoiceManagedTurnPreviewParameters,
  options: LocalNodeRequestOptions,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const validated = yield* validate(
        voiceManagedTurnPreviewParametersSchema,
        parameters,
      );
      const result = yield* Effect.tryPromise({
        catch: transportFailure,
        try: () =>
          request(
            { method: "voice.managed-turn.preview", parameters: validated },
            voiceManagedTurnPreviewResultSchema,
            options,
          ),
      });
      if (!matchesPreview(result, validated))
        return yield* Effect.fail(invalidResponse());
      return result;
    }),
  );

export const makeVoiceManagedTurnClient = (
  request: LocalNodeRequester,
): VoiceManagedTurnClient => ({
  confirmVoiceManagedTurn: (parameters, options) =>
    confirmVoiceManagedTurn(request, parameters, options),
  previewVoiceManagedTurn: (parameters, options) =>
    previewVoiceManagedTurn(request, parameters, options),
});
