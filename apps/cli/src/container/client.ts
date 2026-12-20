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

const confirmContainerCreate =
  (node: CliNodeOperations) => (input: ContainerCreateConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerCreateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmContainerCreate(parameters, options),
      { commandId: input.commandId },
    );

const confirmContainerRename =
  (node: CliNodeOperations) => (input: ContainerRenameConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerRenameConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmContainerRename(parameters, options),
      { commandId: input.commandId },
    );

const listContainerIndex =
  (node: CliNodeOperations) => (input: ContainerIndexListParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerIndexListParametersSchema,
      (client, parameters, options) =>
        client.listContainerIndex(parameters, options),
    );

const listContainers =
  (node: CliNodeOperations) => (input: ContainerListParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerListParametersSchema,
      (client, parameters, options) =>
        client.listContainers(parameters, options),
    );

const previewContainerCreate =
  (node: CliNodeOperations) => (input: ContainerCreatePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerCreatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewContainerCreate(parameters, options),
    );

const previewContainerRename =
  (node: CliNodeOperations) => (input: ContainerRenamePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerRenamePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewContainerRename(parameters, options),
    );

const showContainer =
  (node: CliNodeOperations) => (input: ContainerShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      containerShowParametersSchema,
      (client, parameters, options) =>
        client.showContainer(parameters, options),
    );

export const makeContainerClient = (node: CliNodeOperations) => ({
  confirmContainerCreate: confirmContainerCreate(node),
  confirmContainerRename: confirmContainerRename(node),
  listContainerIndex: listContainerIndex(node),
  listContainers: listContainers(node),
  previewContainerCreate: previewContainerCreate(node),
  previewContainerRename: previewContainerRename(node),
  showContainer: showContainer(node),
});

export type ContainerCliDependencies = ReturnType<typeof makeContainerClient>;
