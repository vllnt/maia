import {
  type TeamWorkspaceBootstrapApplyParameters,
  type TeamWorkspaceBootstrapApplyResult,
  teamWorkspaceBootstrapApplyResultSchema,
  type TeamWorkspaceBootstrapPreviewParameters,
  type TeamWorkspaceBootstrapPreviewResult,
  teamWorkspaceBootstrapPreviewResultSchema,
} from "@maiaos/protocol";

import {
  type EffectClient,
  type LocalNodeEffectRequester,
  verifiedMutation,
} from "../request/effect.js";
import { MaiaClientError } from "../request/index.js";

import type { TeamWorkspaceClient } from "./team-workspace.js";

const requireMatch = (matches: boolean): void => {
  if (!matches)
    throw new MaiaClientError(
      "invalid_response",
      "The Team Workspace bootstrap response did not match the request.",
    );
};

const parsePreview = (
  value: unknown,
  parameters: TeamWorkspaceBootstrapPreviewParameters,
): TeamWorkspaceBootstrapPreviewResult => {
  const result = teamWorkspaceBootstrapPreviewResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.expectedBootstrapRevision === parameters.expectedBootstrapRevision,
  );
  return result;
};

const parseApply = (
  value: unknown,
  parameters: TeamWorkspaceBootstrapApplyParameters,
): TeamWorkspaceBootstrapApplyResult => {
  const result = teamWorkspaceBootstrapApplyResultSchema.parse(value);
  requireMatch(
    result.commandId === parameters.commandId &&
      result.inputDigest === parameters.inputDigest &&
      result.previewId === parameters.previewId,
  );
  return result;
};

export const makeTeamWorkspaceOperations = <TError>(
  request: LocalNodeEffectRequester<TError>,
): EffectClient<TeamWorkspaceClient, MaiaClientError | TError> => ({
  applyTeamWorkspaceBootstrap: (parameters, options) =>
    verifiedMutation(
      request(
        { method: "team-workspace.bootstrap.apply", parameters },
        { parse: (value) => parseApply(value, parameters) },
        options,
      ),
      options,
    ),
  previewTeamWorkspaceBootstrap: (parameters, options) =>
    request(
      { method: "team-workspace.bootstrap.preview", parameters },
      { parse: (value) => parsePreview(value, parameters) },
      options,
    ),
});
