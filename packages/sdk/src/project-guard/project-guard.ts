import type {
  ProjectGuardConfirmParameters,
  ProjectGuardConfirmResult,
  ProjectGuardPreviewParameters,
  ProjectGuardPreviewResult,
  ProjectGuardShowParameters,
  ProjectGuardShowResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeProjectGuardOperations } from "./effect.js";

export type ProjectGuardClient = {
  readonly confirmProjectGuard: (
    parameters: ProjectGuardConfirmParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectGuardConfirmResult>;
  readonly previewProjectGuard: (
    parameters: ProjectGuardPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectGuardPreviewResult>;
  readonly showProjectGuard: (
    parameters: ProjectGuardShowParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectGuardShowResult>;
};

export const makeProjectGuardClient = (
  request: LocalNodeRequester,
): ProjectGuardClient =>
  toPromiseClient<ProjectGuardClient>(
    makeProjectGuardOperations(fromPromiseRequester(request)),
  );

export {
  type ApprovalGrants,
  COORDINATOR_APPROVAL_GRANTS,
  DEFAULT_APPROVAL_GRANTS,
  DEFAULT_SESSION_GUARD_LIMITS,
  type ProjectGuard,
  type ProjectGuardConfirmParameters,
  projectGuardConfirmParametersSchema,
  type ProjectGuardConfirmResult,
  projectGuardConfirmResultSchema,
  type ProjectGuardPreviewParameters,
  projectGuardPreviewParametersSchema,
  type ProjectGuardPreviewResult,
  projectGuardPreviewResultSchema,
  type ProjectGuardShowParameters,
  projectGuardShowParametersSchema,
  type ProjectGuardShowResult,
  projectGuardShowResultSchema,
  SESSION_GUARD_BOUNDS,
  SESSION_GUARD_ERROR_CODES,
  SESSION_ROLE_DENIED_ERROR_CODE,
  type SessionGuardLimits,
  type SessionRole,
} from "@maiaos/protocol";
