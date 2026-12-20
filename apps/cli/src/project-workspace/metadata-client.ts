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

const confirmProjectArchive =
  (node: CliNodeOperations) => (input: ProjectArchiveConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectArchiveConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectArchive(parameters, options),
      { commandId: input.commandId },
    );

const confirmProjectCreate =
  (node: CliNodeOperations) => (input: ProjectCreateConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectCreateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectCreate(parameters, options),
      { commandId: input.commandId },
    );

const confirmProjectRename =
  (node: CliNodeOperations) => (input: ProjectRenameConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRenameConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectRename(parameters, options),
      { commandId: input.commandId },
    );

const confirmProjectRestore =
  (node: CliNodeOperations) => (input: ProjectRestoreConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRestoreConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmProjectRestore(parameters, options),
      { commandId: input.commandId },
    );

const previewProjectArchive =
  (node: CliNodeOperations) => (input: ProjectArchivePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectArchivePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectArchive(parameters, options),
    );

const previewProjectCreate =
  (node: CliNodeOperations) => (input: ProjectCreatePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectCreatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectCreate(parameters, options),
    );

const previewProjectRename =
  (node: CliNodeOperations) => (input: ProjectRenamePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRenamePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectRename(parameters, options),
    );

const previewProjectRestore =
  (node: CliNodeOperations) => (input: ProjectRestorePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      projectRestorePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewProjectRestore(parameters, options),
    );

export const makeProjectMetadataClient = (node: CliNodeOperations) => ({
  confirmProjectArchive: confirmProjectArchive(node),
  confirmProjectCreate: confirmProjectCreate(node),
  confirmProjectRename: confirmProjectRename(node),
  confirmProjectRestore: confirmProjectRestore(node),
  previewProjectArchive: previewProjectArchive(node),
  previewProjectCreate: previewProjectCreate(node),
  previewProjectRename: previewProjectRename(node),
  previewProjectRestore: previewProjectRestore(node),
});

export type ProjectMetadataCliDependencies = ReturnType<
  typeof makeProjectMetadataClient
>;
