import {
  type ApprovalListParameters,
  approvalListResultSchema,
  type ApprovalRespondParameters,
  approvalRespondResultSchema,
  type ApprovalShowParameters,
  approvalShowResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { ApprovalClient } from "./approval.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The approval response did not match the request.",
    );
};

const parseList = (value: unknown, input: ApprovalListParameters) => {
  const result = approvalListResultSchema.parse(value);
  requireMatch(
    result.items.length <= input.limit &&
      result.items.every(
        (item) =>
          (input.sessionId === undefined ||
            item.sessionId === input.sessionId) &&
          (input.pendingOnly === false || item.status === "pending"),
      ),
  );
  return result;
};
const parseShow = (value: unknown, input: ApprovalShowParameters) => {
  const result = approvalShowResultSchema.parse(value);
  requireMatch(result.approval.approvalId === input.approvalId);
  return result;
};
/** The Node resolved the request the person read, as they decided. */
export const decided = (
  status: string,
  input: Pick<ApprovalRespondParameters, "decision">,
  forSession: boolean,
): boolean => {
  if (input.decision === "answer") return status === "answered";
  if (input.decision === "deny") return status === "denied";
  return (
    status === "approved" &&
    forSession === (input.decision === "approve_for_session")
  );
};
const parseRespond = (value: unknown, input: ApprovalRespondParameters) => {
  const result = approvalRespondResultSchema.parse(value);
  const { approval, commandId } = result;
  requireMatch(
    commandId === input.commandId &&
      approval.approvalId === input.approvalId &&
      approval.requestDigest === input.requestDigest &&
      decided(approval.status, input, approval.resolution?.forSession === true),
  );
  return result;
};

/** Worker approvals and questions: a person reads them and answers with a receipt. */
export const makeApprovalOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<ApprovalClient, MaiaClientError | TError> => ({
  listApprovals: (parameters, options) =>
    request(
      { method: "approval.list", parameters },
      { parse: (value) => parseList(value, parameters) },
      options,
    ),
  respondToApproval: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "approval.respond", parameters },
        { parse: (value) => parseRespond(value, parameters) },
        options,
      ),
      options,
    ),
  showApproval: (parameters, options) =>
    request(
      { method: "approval.show", parameters },
      { parse: (value) => parseShow(value, parameters) },
      options,
    ),
});
