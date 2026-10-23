import type {
  TeamWorkspaceBootstrapApplyParameters,
  TeamWorkspaceBootstrapApplyResult,
  TeamWorkspaceBootstrapPreviewParameters,
  TeamWorkspaceBootstrapPreviewResult,
} from "@maiaos/protocol";

import { fromPromiseRequester, toPromiseClient } from "../request/effect.js";
import type {
  LocalNodeRequester,
  LocalNodeRequestOptions,
} from "../request/index.js";

import { makeTeamWorkspaceOperations } from "./effect.js";

export type TeamWorkspaceClient = {
  readonly applyTeamWorkspaceBootstrap: (
    parameters: TeamWorkspaceBootstrapApplyParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TeamWorkspaceBootstrapApplyResult>;
  readonly previewTeamWorkspaceBootstrap: (
    parameters: TeamWorkspaceBootstrapPreviewParameters,
    options: LocalNodeRequestOptions,
  ) => Promise<TeamWorkspaceBootstrapPreviewResult>;
};

export const makeTeamWorkspaceClient = (
  request: LocalNodeRequester,
): TeamWorkspaceClient =>
  toPromiseClient<TeamWorkspaceClient>(
    makeTeamWorkspaceOperations(fromPromiseRequester(request)),
  );

export {
  MAX_TEAM_WORKSPACE_BOOTSTRAP_NAME_BYTES,
  TEAM_WORKSPACE_BOOTSTRAP_ERROR_CODES,
  TEAM_WORKSPACE_BOOTSTRAP_PREVIEW_TTL_MILLISECONDS,
  TEAM_WORKSPACE_BOOTSTRAP_SCHEMA_VERSION,
  type TeamWorkspaceBootstrapApplyParameters,
  teamWorkspaceBootstrapApplyParametersSchema,
  type TeamWorkspaceBootstrapApplyResult,
  teamWorkspaceBootstrapApplyResultSchema,
  type TeamWorkspaceBootstrapErrorCode,
  type TeamWorkspaceBootstrapPreviewParameters,
  teamWorkspaceBootstrapPreviewParametersSchema,
  type TeamWorkspaceBootstrapPreviewResult,
  teamWorkspaceBootstrapPreviewResultSchema,
} from "@maiaos/protocol";
