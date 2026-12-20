import {
  type ConnectionCapacitySetParameters,
  connectionCapacitySetParametersSchema,
  type ConnectionCreateParameters,
  connectionCreateParametersSchema,
  type ConnectionDetectParameters,
  connectionDetectParametersSchema,
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateParametersSchema,
  type ConnectionListParameters,
  connectionListParametersSchema,
  type ConnectionLoginCompleteParameters,
  connectionLoginCompleteParametersSchema,
  type ConnectionLoginStartParameters,
  connectionLoginStartParametersSchema,
  type ConnectionModelsListParameters,
  connectionModelsListParametersSchema,
  type ConnectionShowParameters,
  connectionShowParametersSchema,
  type ConnectionStateSetParameters,
  connectionStateSetParametersSchema,
  type ConnectionSystemConfirmParameters,
  connectionSystemConfirmParametersSchema,
  type ConnectionSystemPreviewParameters,
  connectionSystemPreviewParametersSchema,
  type ConnectionUpkeepConfirmParameters,
  connectionUpkeepConfirmParametersSchema,
  type ConnectionUpkeepPreviewParameters,
  connectionUpkeepPreviewParametersSchema,
  type ConnectionUpkeepRefreshParameters,
  connectionUpkeepRefreshParametersSchema,
  type ConnectionUsageShowParameters,
  connectionUsageShowParametersSchema,
  type HarnessInstallConfirmParameters,
  harnessInstallConfirmParametersSchema,
  type HarnessInstallPreviewParameters,
  harnessInstallPreviewParametersSchema,
  harnessUpdateConfirmParametersSchema,
  harnessUpdatePreviewParametersSchema,
  type InstalledHarnessListResult,
} from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

import { makeConnectionAccessClient } from "./access.js";

const readClient = (node: CliNodeOperations) => ({
  listConnectionModels: (input: ConnectionModelsListParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionModelsListParametersSchema,
      (client, parameters, options) =>
        client.listConnectionModels(parameters, options),
    ),
  listConnections: (input: ConnectionListParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionListParametersSchema,
      (client, parameters, options) =>
        client.listConnections(parameters, options),
    ),
  showConnection: (input: ConnectionShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionShowParametersSchema,
      (client, parameters, options) =>
        client.showConnection(parameters, options),
    ),
  showConnectionUsage: (input: ConnectionUsageShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionUsageShowParametersSchema,
      (client, parameters, options) =>
        client.showConnectionUsage(parameters, options),
    ),
});
const mutationClient = (node: CliNodeOperations) => ({
  createConnection: (input: ConnectionCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionCreateParametersSchema,
      (client, parameters, options) =>
        client.createConnection(parameters, options),
      { commandId: input.commandId },
    ),
  setConnectionCapacity: (input: ConnectionCapacitySetParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionCapacitySetParametersSchema,
      (client, parameters, options) =>
        client.setConnectionCapacity(parameters, options),
      { commandId: input.commandId },
    ),
  setConnectionState: (input: ConnectionStateSetParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionStateSetParametersSchema,
      (client, parameters, options) =>
        client.setConnectionState(parameters, options),
      { commandId: input.commandId },
    ),
});

const signInClient = (node: CliNodeOperations) => ({
  /** The code travels in the request body and nowhere else; the result never carries it. */
  completeConnectionLogin: (input: ConnectionLoginCompleteParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionLoginCompleteParametersSchema,
      (client, parameters, options) =>
        client.completeConnectionLogin(parameters, options),
      { commandId: input.commandId },
    ),
  /** The key travels in the request body and nowhere else; the result never carries it. */
  createGatewayConnection: (input: ConnectionGatewayCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGatewayCreateParametersSchema,
      (client, parameters, options) =>
        client.createGatewayConnection(parameters, options),
      { commandId: input.commandId },
    ),
  startConnectionLogin: (input: ConnectionLoginStartParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionLoginStartParametersSchema,
      (client, parameters, options) =>
        client.startConnectionLogin(parameters, options),
      { commandId: input.commandId },
    ),
});

/** Detect the installed CLIs, then preview and confirm their use (`maia setup`). */
const systemClient = (node: CliNodeOperations) => ({
  confirmSystemConnections: (input: ConnectionSystemConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionSystemConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmSystemConnections(parameters, options),
      { commandId: input.commandId },
    ),
  detectConnections: (input: ConnectionDetectParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionDetectParametersSchema,
      (client, parameters, options) =>
        client.detectConnections(parameters, options),
    ),
  /** The harness CLIs on the Node's machine; the read takes no parameter. */
  listInstalledHarnesses: (): CliNodeEffect<InstalledHarnessListResult> =>
    node.runNodeClientOperation((client, options) =>
      client.listInstalledHarnesses({}, options),
    ),
  previewSystemConnections: (input: ConnectionSystemPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionSystemPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewSystemConnections(parameters, options),
    ),
});

/** Ask the registry for newer vendor versions, then preview and confirm an update policy. */
const upkeepClient = (node: CliNodeOperations) => ({
  confirmConnectionUpkeep: (input: ConnectionUpkeepConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionUpkeepConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmConnectionUpkeep(parameters, options),
      { commandId: input.commandId },
    ),
  previewConnectionUpkeep: (input: ConnectionUpkeepPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionUpkeepPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewConnectionUpkeep(parameters, options),
    ),
  refreshConnectionUpkeep: (input: ConnectionUpkeepRefreshParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionUpkeepRefreshParametersSchema,
      (client, parameters, options) =>
        client.refreshConnectionUpkeep(parameters, options),
    ),
});

/** Plan, then install Claude Code or Codex with npm. */
const harnessInstallClient = (node: CliNodeOperations) => ({
  confirmHarnessInstall: (input: HarnessInstallConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      harnessInstallConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmHarnessInstall(parameters, options),
      { commandId: input.commandId },
    ),
  previewHarnessInstall: (input: HarnessInstallPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      harnessInstallPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewHarnessInstall(parameters, options),
    ),
});

/** Plan, then update a Claude Code or Codex that npm installed for this user. */
const harnessUpdateClient = (node: CliNodeOperations) => ({
  confirmHarnessUpdate: (input: HarnessInstallConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      harnessUpdateConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmHarnessUpdate(parameters, options),
      { commandId: input.commandId },
    ),
  previewHarnessUpdate: (input: HarnessInstallPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      harnessUpdatePreviewParametersSchema,
      (client, parameters, options) =>
        client.previewHarnessUpdate(parameters, options),
    ),
});

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeConnectionClient = (node: CliNodeOperations) => ({
  ...makeConnectionAccessClient(node),
  ...readClient(node),
  ...mutationClient(node),
  ...signInClient(node),
  ...systemClient(node),
  ...upkeepClient(node),
  ...harnessInstallClient(node),
  ...harnessUpdateClient(node),
});
export type ConnectionCliDependencies = ReturnType<typeof makeConnectionClient>;
