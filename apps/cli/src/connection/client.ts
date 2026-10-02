import {
  type ConnectionCapacitySetParameters,
  connectionCapacitySetParametersSchema,
  type ConnectionCreateParameters,
  connectionCreateParametersSchema,
  type ConnectionGatewayCreateParameters,
  connectionGatewayCreateParametersSchema,
  type ConnectionListParameters,
  connectionListParametersSchema,
  type ConnectionLoginStartParameters,
  connectionLoginStartParametersSchema,
  type ConnectionModelsListParameters,
  connectionModelsListParametersSchema,
  type ConnectionShowParameters,
  connectionShowParametersSchema,
  type ConnectionStateSetParameters,
  connectionStateSetParametersSchema,
  type ConnectionUsageShowParameters,
  connectionUsageShowParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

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

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makeConnectionClient = (node: CliNodeOperations) => ({
  ...readClient(node),
  ...mutationClient(node),
  ...signInClient(node),
});
export type ConnectionCliDependencies = ReturnType<typeof makeConnectionClient>;
