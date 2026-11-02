import {
  type ApprovalGrants,
  type ProjectGuardConfirmParameters,
  projectGuardConfirmResultSchema,
  type ProjectGuardPreviewParameters,
  projectGuardPreviewResultSchema,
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

/** Every grant the request names is the one the Node reports. */
const namedGrantsHold = (
  named: Partial<ApprovalGrants> | undefined,
  actual: ApprovalGrants,
): boolean => (named?.coordinator ?? actual.coordinator) === actual.coordinator;

const parseShow = (value: unknown, input: ProjectGuardShowParameters) => {
  const result = projectGuardShowResultSchema.parse(value);
  requireMatch(result.guard.projectId === input.projectId);
  return result;
};
const parsePreview = (value: unknown, input: ProjectGuardPreviewParameters) => {
  const result = projectGuardPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.projectId === input.projectId &&
      sameLimits(result.limits, input.limits) &&
      namedGrantsHold(input.approvalGrants, result.approvalGrants),
  );
  return result;
};
const parseConfirm = (value: unknown, input: ProjectGuardConfirmParameters) => {
  const result = projectGuardConfirmResultSchema.parse(value);
  requireMatch(
    result.commandId === input.commandId &&
      result.expectedRevision === input.expectedRevision &&
      result.inputDigest === input.inputDigest &&
      result.guard.projectId === input.projectId &&
      sameLimits(result.guard.limits, input.limits) &&
      namedGrantsHold(input.approvalGrants, result.guard.approvalGrants),
  );
  return result;
};

/** Project fan-out guards; a confirm with an unknown outcome reports `outcome_unknown`. */
export const makeProjectGuardOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ProjectGuardClient, MaiaClientError | TError> => ({
  confirmProjectGuard: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "project.guard.confirm", parameters },
        { parse: (value) => parseConfirm(value, parameters) },
        options,
      ),
      options,
    ),
  previewProjectGuard: (parameters, options) =>
    request(
      { method: "project.guard.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
  showProjectGuard: (parameters, options) =>
    request(
      { method: "project.guard.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
