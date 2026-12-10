import {
  type ProjectArchiveConfirmParameters,
  projectArchiveConfirmParametersSchema,
  type ProjectArchivePreviewParameters,
  projectArchivePreviewParametersSchema,
  type ProjectCreateConfirmParameters,
  projectCreateConfirmParametersSchema,
  type ProjectCreatePreviewParameters,
  projectCreatePreviewParametersSchema,
  type ProjectRenameConfirmParameters,
  projectRenameConfirmParametersSchema,
  type ProjectRenamePreviewParameters,
  projectRenamePreviewParametersSchema,
  type ProjectRestoreConfirmParameters,
  projectRestoreConfirmParametersSchema,
  type ProjectRestorePreviewParameters,
  projectRestorePreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

// eslint-disable-next-line max-lines-per-function -- Eight explicit SDK bindings share one invocation-owned connector.
export const makeProjectMetadataClient = (node: CliNodeOperations) => ({
  confirmProjectArchive: (input: ProjectArchiveConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectArchiveConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectArchive(parameters, options),
      { commandId: input.commandId },
    ),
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
  confirmProjectRestore: (input: ProjectRestoreConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRestoreConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectRestore(parameters, options),
      { commandId: input.commandId },
    ),
  previewProjectArchive: (input: ProjectArchivePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectArchivePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectArchive(parameters, options),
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
  previewProjectRestore: (input: ProjectRestorePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRestorePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectRestore(parameters, options),
    ),
});

export type ProjectMetadataCliDependencies = ReturnType<
  typeof makeProjectMetadataClient
>;
