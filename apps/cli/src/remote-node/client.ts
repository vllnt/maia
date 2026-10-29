import {
  type RemoteNodeInstallConfirmParameters,
  remoteNodeInstallConfirmParametersSchema,
  type RemoteNodeInstallPreviewParameters,
  remoteNodeInstallPreviewParametersSchema,
  type RemoteNodeListParameters,
  remoteNodeListParametersSchema,
  type RemoteNodeRegisterConfirmParameters,
  remoteNodeRegisterConfirmParametersSchema,
  type RemoteNodeRegisterPreviewParameters,
  remoteNodeRegisterPreviewParametersSchema,
  type RemoteNodeRemoveConfirmParameters,
  remoteNodeRemoveConfirmParametersSchema,
  type RemoteNodeRemovePreviewParameters,
  remoteNodeRemovePreviewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

const registerOperations = (node: CliNodeOperations) => ({
  confirmRemoteNodeRegister: (input: RemoteNodeRegisterConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeRegisterConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmRemoteNodeRegister(parameters, options),
      { commandId: input.commandId },
    ),
  previewRemoteNodeRegister: (input: RemoteNodeRegisterPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeRegisterPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewRemoteNodeRegister(parameters, options),
    ),
});

const installOperations = (node: CliNodeOperations) => ({
  confirmRemoteNodeInstall: (input: RemoteNodeInstallConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeInstallConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmRemoteNodeInstall(parameters, options),
      { commandId: input.commandId },
    ),
  previewRemoteNodeInstall: (input: RemoteNodeInstallPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeInstallPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewRemoteNodeInstall(parameters, options),
    ),
});

/** The remote Node registry's operations, always on the local Node. */
export const makeRemoteNodeClient = (node: CliNodeOperations) => ({
  ...installOperations(node),
  ...registerOperations(node),
  confirmRemoteNodeRemove: (input: RemoteNodeRemoveConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeRemoveConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmRemoteNodeRemove(parameters, options),
      { commandId: input.commandId },
    ),
  listRemoteNodes: (input: RemoteNodeListParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeListParametersSchema,
      (client, parameters, options) =>
        client.listRemoteNodes(parameters, options),
    ),
  previewRemoteNodeRemove: (input: RemoteNodeRemovePreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      remoteNodeRemovePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewRemoteNodeRemove(parameters, options),
    ),
});

export type RemoteNodeCliDependencies = ReturnType<typeof makeRemoteNodeClient>;
