import {
  type InteractionAnswer,
  type InteractionCancelParameters,
  interactionCancelResultSchema,
  type InteractionCreateParameters,
  interactionCreateResultSchema,
  type InteractionListParameters,
  interactionListResultSchema,
  type InteractionRespondParameters,
  interactionRespondResultSchema,
  type InteractionShowParameters,
  interactionShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { InteractionClient } from "./interaction.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The interaction response did not match the request.",
    );
};
const sameAnswer = (
  actual: InteractionAnswer | undefined,
  expected: InteractionAnswer,
): boolean => {
  if (actual?.kind === "text" && expected.kind === "text")
    return actual.value === expected.value;
  return (
    actual?.kind === "selection" &&
    expected.kind === "selection" &&
    actual.optionIds.length === expected.optionIds.length &&
    actual.optionIds.every((id, index) => id === expected.optionIds[index])
  );
};
const parseCreate = (value: unknown, input: InteractionCreateParameters) => {
  const result = interactionCreateResultSchema.parse(value);
  const record = result.interaction;
  requireMatch(
    result.commandId === input.commandId &&
      record.projectId === input.projectId &&
      record.sessionId === input.sessionId &&
      record.kind === input.kind &&
      record.subject === input.subject &&
      record.body === input.body &&
      (input.expiresAt === undefined
        ? record.expiresAt === null
        : record.expiresAt === input.expiresAt),
  );
  if (record.kind === "selection" && input.kind === "selection") {
    requireMatch(
      record.options.length === input.options.length &&
        record.options.every(
          (option, index) =>
            option.optionId === input.options[index]?.optionId &&
            option.label === input.options[index]?.label,
        ),
    );
  }
  return result;
};
const parseList = (value: unknown, input: InteractionListParameters) => {
  const result = interactionListResultSchema.parse(value);
  requireMatch(
    result.projectId === input.projectId &&
      result.sessionId === input.sessionId &&
      result.items.length <= input.limit &&
      (input.lifecycleStatus === undefined ||
        result.items.every(
          (item) => item.lifecycleStatus === input.lifecycleStatus,
        )) &&
      (result.nextCursor === undefined ||
        result.nextCursor !== input.afterCursor),
  );
  return result;
};
const parseShow = (value: unknown, input: InteractionShowParameters) => {
  const result = interactionShowResultSchema.parse(value);
  requireMatch(result.interaction.interactionId === input.interactionId);
  return result;
};
const parseRespond = (value: unknown, input: InteractionRespondParameters) => {
  const result = interactionRespondResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.interaction.interactionId === input.interactionId &&
      result.expectedRevision === input.expectedRevision &&
      sameAnswer(result.interaction.answer, input.answer),
  );
  return result;
};
const parseCancel = (value: unknown, input: InteractionCancelParameters) => {
  const result = interactionCancelResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.interaction.interactionId === input.interactionId &&
      result.expectedRevision === input.expectedRevision,
  );
  return result;
};

const makeInteractionReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<
  EffectClient<InteractionClient, TError>,
  "listInteractions" | "showInteraction"
> => ({
  listInteractions: (parameters, options) =>
    request(
      { method: "interaction.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showInteraction: (parameters, options) =>
    request(
      { method: "interaction.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
const makeInteractionMutations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Omit<
  EffectClient<InteractionClient, TError>,
  "listInteractions" | "showInteraction"
> => ({
  cancelInteraction: (parameters, options) =>
    request(
      { method: "interaction.cancel", parameters },
      { parse: (value) => parseCancel(value, parameters) },
      options,
    ),
  createInteraction: (parameters, options) =>
    request(
      { method: "interaction.create", parameters },
      { parse: (value) => parseCreate(value, parameters) },
      options,
    ),
  respondToInteraction: (parameters, options) =>
    request(
      { method: "interaction.respond", parameters },
      { parse: (value) => parseRespond(value, parameters) },
      options,
    ),
});
export const makeInteractionOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<InteractionClient, MaiaClientError | TError> => ({
  ...makeInteractionReads(request),
  ...makeInteractionMutations<MaiaClientError | TError>(
    (payload, output, options) =>
      verifiedMutation(request(payload, output, options), options),
  ),
});
