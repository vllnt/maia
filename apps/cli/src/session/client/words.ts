import type { SessionCreationOutcome } from "@maiaos/sdk";
import type {
  LocalNodeEffectClient,
  SessionCreationEffectClient,
} from "@maiaos/sdk/node/effect";
import * as Effect from "effect/Effect";

import { nodeAnswerOf } from "../../local-node/index.js";

/**
 * The SDK's batch keeps a refused step's code and drops the Node's words,
 * which name the fix (SELF-FU1). This client of the batch keeps them, by the
 * command ID of each create, start and send.
 */
export const keepingWords = (
  client: LocalNodeEffectClient,
  said: Map<string, string>,
): SessionCreationEffectClient => {
  const keep = <TValue, TError>(
    commandId: string,
    step: Effect.Effect<TValue, TError>,
  ) =>
    Effect.tapError(step, (error) =>
      Effect.sync(() => {
        const answer = nodeAnswerOf(error);
        if (answer !== undefined) said.set(commandId, answer.message);
      }),
    );
  return {
    createSession: (parameters, options) =>
      keep(parameters.commandId, client.createSession(parameters, options)),
    getReceipt: (parameters, options) => client.getReceipt(parameters, options),
    listWorkspaces: (parameters, options) =>
      client.listWorkspaces(parameters, options),
    sendTurn: (parameters, options) =>
      keep(parameters.commandId, client.sendTurn(parameters, options)),
    showSession: (parameters, options) =>
      client.showSession(parameters, options),
    startSession: (parameters, options) =>
      keep(parameters.commandId, client.startSession(parameters, options)),
  };
};

/** A refused outcome with the words the Node gave for its step, as `operationError` keeps them. */
export const withWords = (
  outcome: SessionCreationOutcome,
  said: ReadonlyMap<string, string>,
): SessionCreationOutcome => {
  const { error } = outcome;
  const message =
    error?.message === undefined && error?.commandId !== undefined
      ? said.get(error.commandId)
      : undefined;
  return error === undefined || message === undefined
    ? outcome
    : { ...outcome, error: { ...error, message } };
};
