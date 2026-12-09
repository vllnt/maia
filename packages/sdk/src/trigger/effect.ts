import {
  type TriggerCancelParameters,
  triggerCancelResultSchema,
  type TriggerCreateParameters,
  triggerCreateResultSchema,
  type TriggerListParameters,
  triggerListResultSchema,
  type TriggerShowParameters,
  triggerShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { TriggerClient } from "./trigger.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The trigger response did not match the request.",
    );
};

const parseCreate = (value: unknown, input: TriggerCreateParameters) => {
  const result = triggerCreateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.trigger.sessionId === input.sessionId &&
      result.trigger.source === input.source,
  );
  return result;
};

const parseCancel = (value: unknown, input: TriggerCancelParameters) => {
  const result = triggerCancelResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.triggers.length === input.triggerIds.length &&
      result.triggers.every(
        ({ triggerId }, index) => triggerId === input.triggerIds[index],
      ),
  );
  return result;
};

const parseList = (value: unknown, input: TriggerListParameters) => {
  const result = triggerListResultSchema.parse(value);
  requireMatch(
    result.items.every(
      (trigger) =>
        (input.sessionId === undefined ||
          trigger.sessionId === input.sessionId) &&
        (input.projectId === undefined ||
          trigger.projectId === input.projectId) &&
        (input.state === undefined || trigger.state === input.state),
    ) && result.items.length <= (input.limit ?? result.items.length),
  );
  return result;
};

const parseShow = (value: unknown, input: TriggerShowParameters) => {
  const result = triggerShowResultSchema.parse(value);
  requireMatch(result.trigger.triggerId === input.triggerId);
  return result;
};

/** The two trigger reads; a read that answers another Session, state or trigger fails as an invalid response. */
const makeTriggerReads = <TError>(
  request: LocalNodeEffectRequester<TError>,
): Pick<TriggerOperations<TError>, "listTriggers" | "showTrigger"> => ({
  listTriggers: (parameters, options) =>
    request(
      { method: "trigger.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  showTrigger: (parameters, options) =>
    request(
      { method: "trigger.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});

type TriggerOperations<TError> = EffectClient<
  TriggerClient,
  MaiaClientError | TError
>;

/**
 * A Session's triggers. A create or cancel with an unknown outcome reports
 * `outcome_unknown`; retry it with the same command ID. A Session or
 * trigger the Node does not hold answers `resource_not_found`; a full
 * Session or Project answers `trigger_limit_reached`, a target it may not
 * watch `trigger_target_refused`.
 */
export const makeTriggerOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): TriggerOperations<TError> => ({
  cancelTriggers: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "trigger.cancel", parameters },
        { parse: (value) => parseCancel(value, parameters) },
        options,
      ),
      options,
    ),
  createTrigger: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "trigger.create", parameters },
        { parse: (value) => parseCreate(value, parameters) },
        options,
      ),
      options,
    ),
  ...makeTriggerReads(request),
});
