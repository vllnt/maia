import type {
  ApprovalListParameters,
  ApprovalListResult,
  ApprovalRespondParameters,
  ApprovalRespondResult,
  ApprovalShowParameters,
  ApprovalShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeApprovalOperations } from "./effect.js";

export type ApprovalClient = {
  readonly listApprovals: (
    parameters: ApprovalListParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ApprovalListResult>;
  readonly respondToApproval: (
    parameters: ApprovalRespondParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ApprovalRespondResult>;
  readonly showApproval: (
    parameters: ApprovalShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ApprovalShowResult>;
};

export const makeApprovalClient = (
  request: LocalNodeRequester,
): ApprovalClient =>
  toPromiseClient<ApprovalClient>(
    makeApprovalOperations(fromPromiseRequester(request)),
  );

export {
  answerTextOf,
  type Approval,
  APPROVAL_ERROR_CODES,
  APPROVAL_SCHEMA_VERSION,
  APPROVAL_TTL_MILLISECONDS,
  type ApprovalErrorCode,
  type ApprovalListParameters,
  approvalListParametersSchema,
  type ApprovalListResult,
  approvalListResultSchema,
  type ApprovalQuestion,
  type ApprovalRespondParameters,
  approvalRespondParametersSchema,
  type ApprovalRespondResult,
  approvalRespondResultSchema,
  approvalSchema,
  type ApprovalShowParameters,
  approvalShowParametersSchema,
  type ApprovalShowResult,
  approvalShowResultSchema,
  MAX_APPROVAL_PAGE_SIZE,
} from "@maiaos/protocol";
