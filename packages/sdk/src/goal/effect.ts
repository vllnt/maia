import {
  type GoalClearParameters,
  goalClearResultSchema,
  type GoalListParameters,
  goalListResultSchema,
  type GoalMarkParameters,
  goalMarkResultSchema,
  type GoalSetParameters,
  goalSetResultSchema,
  type GoalShowParameters,
  goalShowResultSchema,
  type GoalTransitionParameters,
  goalTransitionResultSchema,
  type GoalUpdateParameters,
  goalUpdateResultSchema,
  type SessionPauseConfirmParameters,
  sessionPauseConfirmResultSchema,
  type SessionPausePreviewParameters,
  sessionPausePreviewResultSchema,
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

const dodMatches = (
  lines: readonly { readonly run?: string; readonly text: string }[],
  input: GoalSetParameters["dod"],
) =>
  lines.length === (input?.length ?? 0) &&
  lines.every(
    (line, index) =>
      line.text === input?.[index]?.text && line.run === input[index]?.run,
  );

const parseSet = (value: unknown, input: GoalSetParameters) => {
  const result = goalSetResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.goal.sessionId === input.sessionId &&
      result.goal.text === input.text &&
      dodMatches(result.goal.dod, input.dod),
  );
  return result;
};

const parseMark = (value: unknown, input: GoalMarkParameters) => {
  const result = goalMarkResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.goal.sessionId === input.sessionId &&
      result.goal.dod[input.line - 1]?.done?.evidence === input.evidence,
  );
  return result;
};

const parseTransition = (value: unknown, input: GoalTransitionParameters) => {
  const result = goalTransitionResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.goal.sessionId === input.sessionId &&
      result.goal.state === input.state,
  );
  return result;
};

const parseShow = (value: unknown, input: GoalShowParameters) => {
  const result = goalShowResultSchema.parse(value);
  requireMatch(result.sessionId === input.sessionId);
  return result;
};

const parseList = (value: unknown, input: GoalListParameters) => {
  const result = goalListResultSchema.parse(value);
  requireMatch(
    result.projectId === input.projectId &&
      result.items.length <= (input.limit ?? result.items.length) &&
      (input.state === undefined ||
        result.items.every(({ state }) => state === input.state)),
  );
  return result;
};

const parseUpdate = (value: unknown, input: GoalUpdateParameters) => {
  const result = goalUpdateResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.goal.sessionId === input.sessionId &&
      (input.text === undefined || result.goal.text === input.text) &&
      (input.dod === undefined || dodMatches(result.goal.dod, input.dod)),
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

/** A pause preview echoes the command, the Session and the goal revision it read. */
const parsePausePreview = (
  value: unknown,
  input: SessionPausePreviewParameters,
) => {
  const result = sessionPausePreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.sessionId === input.sessionId,
  );
  return result;
};

/** A pause's receipt echoes its command ID and targets the goal of the Session the confirmation named. */
const parsePauseConfirm = (
  value: unknown,
  input: SessionPauseConfirmParameters,
) => {
  const result = sessionPauseConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.receipt.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.goal.sessionId === input.sessionId &&
      result.receipt.target.id === input.sessionId,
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

const markGoal =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["markGoal"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "goal.mark", parameters },
        { parse: (value) => parseMark(value, parameters) },
        options,
      ),
      options,
    );

const transitionGoal =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["transitionGoal"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "goal.transition", parameters },
        { parse: (value) => parseTransition(value, parameters) },
        options,
      ),
      options,
    );

const confirmSessionPause =
  <TError>(
    request: LocalNodeEffectRequester<TError>,
  ): GoalOperations<TError>["confirmSessionPause"] =>
  (parameters, options) =>
    verifiedMutation(
      request(
        { method: "session.pause.confirm", parameters },
        { parse: (value) => parsePauseConfirm(value, parameters) },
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
 * goal to update, mark, move or clear answers `not_found`, a goal already
 * set, a stale revision or a move its state does not allow answers
 * `conflict`.
 */
export const makeGoalOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): GoalOperations<TError> => ({
  clearGoal: clearGoal(request),
  confirmSessionPause: confirmSessionPause(request),
  listGoals: (parameters, options) =>
    request(
      { method: "goal.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  markGoal: markGoal(request),
  previewSessionPause: (parameters, options) =>
    request(
      { method: "session.pause.preview", parameters },
      { parse: (value) => parsePausePreview(value, parameters) },
      options,
    ),
  setGoal: setGoal(request),
  showGoal: (parameters, options) =>
    request(
      { method: "goal.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
  transitionGoal: transitionGoal(request),
  updateGoal: updateGoal(request),
});
