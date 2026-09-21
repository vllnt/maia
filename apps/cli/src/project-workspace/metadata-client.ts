import {
  type ProjectCreateConfirmParameters,
  projectCreateConfirmParametersSchema,
  type ProjectCreatePreviewParameters,
  projectCreatePreviewParametersSchema,
  type ProjectRenameConfirmParameters,
  projectRenameConfirmParametersSchema,
  type ProjectRenamePreviewParameters,
  projectRenamePreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/client.js";

// eslint-disable-next-line max-lines-per-function -- Four explicit SDK bindings share one invocation-owned connector.
export const makeProjectMetadataClient = (node: CliNodeOperations) => ({
  confirmProjectCreate: (input: ProjectCreateConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectCreateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectCreate(parameters, options),
      { commandId: input.commandId },
    ),
  confirmProjectRename: (input: ProjectRenameConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRenameConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectRename(parameters, options),
      { commandId: input.commandId },
    ),
  previewProjectCreate: (input: ProjectCreatePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectCreatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectCreate(parameters, options),
    ),
  previewProjectRename: (input: ProjectRenamePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRenamePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectRename(parameters, options),
    ),
});

export type ProjectMetadataCliDependencies = ReturnType<
  typeof makeProjectMetadataClient
>;
