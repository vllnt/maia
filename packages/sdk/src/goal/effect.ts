import {
  type GoalClearParameters,
  goalClearResultSchema,
  type GoalSetParameters,
  goalSetResultSchema,
  type GoalShowParameters,
  goalShowResultSchema,
  type GoalUpdateParameters,
  goalUpdateResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { GoalClient } from "./goal.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The goal response did not match the request.",
    );
};

const parseSet = (value: unknown, input: GoalSetParameters) => {
  const result = goalSetResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.goal.sessionId === input.sessionId &&
      result.goal.text === input.text,
  );
  return result;
};

const parseShow = (value: unknown, input: GoalShowParameters) => {
  const result = goalShowResultSchema.parse(value);
  requireMatch(result.sessionId === input.sessionId);
  return result;
};

const parseUpdate = (value: unknown, input: GoalUpdateParameters) => {
  const result = goalUpdateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.goal.sessionId === input.sessionId &&
      result.goal.text === input.text,
  );
  return result;
};

const parseClear = (value: unknown, input: GoalClearParameters) => {
  const result = goalClearResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.sessionId === input.sessionId,
  );
  return result;
};

type GoalOperations<TError> = EffectClient<
  GoalClient,
  MaiaClientError | TError
>;

const clearGoal =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["clearGoal"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "goal.clear", parameters },
        { parse: (value) => parseClear(value, parameters) },
        options,
      ),
      options,
    );

const setGoal =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["setGoal"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "goal.set", parameters },
        { parse: (value) => parseSet(value, parameters) },
        options,
      ),
      options,
    );

const updateGoal =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["updateGoal"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "goal.update", parameters },
        { parse: (value) => parseUpdate(value, parameters) },
        options,
      ),
      options,
    );

/**
 * A Session's goal. A mutation with an unknown outcome reports
 * `outcome_unknown`; retry it with the same command ID. A Session without a
 * goal to update or clear answers `not_found`, a goal already set or a stale
 * revision answers `conflict`.
 */
export const makeGoalOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): GoalOperations<TError> => ({
  clearGoal: clearGoal(request),
  setGoal: setGoal(request),
  showGoal: (parameters, options) =>
    request(
      { method: "goal.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
  updateGoal: updateGoal(request),
});
