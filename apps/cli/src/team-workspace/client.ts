import {
  type TeamWorkspaceBootstrapApplyParameters,
  teamWorkspaceBootstrapApplyParametersSchema,
  type TeamWorkspaceBootstrapPreviewParameters,
  teamWorkspaceBootstrapPreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

export const makeBootstrapClient = (node: CliNodeOperations) => ({
  applyBootstrap: (input: TeamWorkspaceBootstrapApplyParameters) =>
    node.runValidatedNodeOperation(
      input,
      teamWorkspaceBootstrapApplyParametersSchema,
      (client, parameters, options) =>
        client.applyTeamWorkspaceBootstrap(parameters, options),
      { commandId: input.commandId },
    ),
  previewBootstrap: (input: TeamWorkspaceBootstrapPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      teamWorkspaceBootstrapPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewTeamWorkspaceBootstrap(parameters, options),
    ),
});

export type BootstrapClientDependencies = ReturnType<
  typeof makeBootstrapClient
>;
