import type {
  ProjectGuardSetParameters,
  ProjectGuardSetResult,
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
  readonly setProjectGuard: (
    parameters: ProjectGuardSetParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<ProjectGuardSetResult>;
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
  DEFAULT_SESSION_GUARD_LIMITS,
  type ProjectGuard,
  type ProjectGuardSetParameters,
  projectGuardSetParametersSchema,
  type ProjectGuardSetResult,
  projectGuardSetResultSchema,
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
