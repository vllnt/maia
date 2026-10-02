import {
  type ProjectGuardSetParameters,
  projectGuardSetResultSchema,
  type ProjectGuardShowParameters,
  projectGuardShowResultSchema,
  type SessionGuardLimits,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ProjectGuardClient } from "./project-guard.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Project guard response did not match the request.",
    );
};

const sameLimits = (
  left: SessionGuardLimits,
  right: SessionGuardLimits,
): boolean =>
  left.maxDepth === right.maxDepth &&
  left.maxLeasesPerSession === right.maxLeasesPerSession &&
  left.maxLiveChildren === right.maxLiveChildren &&
  left.maxMessagesPerMinute === right.maxMessagesPerMinute;

const parseShow = (value: unknown, input: ProjectGuardShowParameters) => {
  const result = projectGuardShowResultSchema.parse(value);
  requireMatch(result.guard.projectId === input.projectId);
  return result;
};
const parseSet = (value: unknown, input: ProjectGuardSetParameters) => {
  const result = projectGuardSetResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.guard.projectId === input.projectId &&
      sameLimits(result.guard.limits, input.limits),
  );
  return result;
};

/** Project fan-out guards; a set with an unknown outcome reports `outcome_unknown`. */
export const makeProjectGuardOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProjectGuardClient, MaiaClientError | TError> => ({
  setProjectGuard: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.guard.set", parameters },
        { parse: (value) => parseSet(value, parameters) },
        options,
      ),
      options,
    ),
  showProjectGuard: (parameters, options) =>
    request(
      { method: "project.guard.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
