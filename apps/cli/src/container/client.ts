import {
  type ContainerCreateConfirmParameters,
  containerCreateConfirmParametersSchema,
  type ContainerCreatePreviewParameters,
  containerCreatePreviewParametersSchema,
  type ContainerIndexListParameters,
  containerIndexListParametersSchema,
  type ContainerListParameters,
  containerListParametersSchema,
  type ContainerRenameConfirmParameters,
  containerRenameConfirmParametersSchema,
  type ContainerRenamePreviewParameters,
  containerRenamePreviewParametersSchema,
  type ContainerShowParameters,
  containerShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

// eslint-disable-next-line max-lines-per-function -- Mechanical SDK bindings share one invocation-owned connector.
export const makeContainerClient = (node: CliNodeOperations) => ({
  confirmContainerCreate: (input: ContainerCreateConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerCreateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmContainerCreate(parameters, options),
      { commandId: input.commandId },
    ),
  confirmContainerRename: (input: ContainerRenameConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerRenameConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmContainerRename(parameters, options),
      { commandId: input.commandId },
    ),
  listContainerIndex: (input: ContainerIndexListParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerIndexListParametersSchema,
      (client, parameters, options) =>
        client.listContainerIndex(parameters, options),
    ),
  listContainers: (input: ContainerListParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerListParametersSchema,
      (client, parameters, options) =>
        client.listContainers(parameters, options),
    ),
  previewContainerCreate: (input: ContainerCreatePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerCreatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewContainerCreate(parameters, options),
    ),
  previewContainerRename: (input: ContainerRenamePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerRenamePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewContainerRename(parameters, options),
    ),
  showContainer: (input: ContainerShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerShowParametersSchema,
      (client, parameters, options) =>
        client.showContainer(parameters, options),
    ),
});

export type ContainerCliDependencies = ReturnType<typeof makeContainerClient>;
