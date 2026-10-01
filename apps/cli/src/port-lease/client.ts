import {
  type PortLeaseAcquireParameters,
  portLeaseAcquireParametersSchema,
  type PortLeaseListParameters,
  portLeaseListParametersSchema,
  type PortLeaseReleaseParameters,
  portLeaseReleaseParametersSchema,
  type PortLeaseRenewParameters,
  portLeaseRenewParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/client.js";

/** Lease changes carry their command id, so an unknown outcome names what to reconcile. */
const mutationClient = (node: CliNodeOperations) => ({
  acquirePortLease: (input: PortLeaseAcquireParameters) =>
    node.runValidatedNodeOperation(
      input,
      portLeaseAcquireParametersSchema,
      (client, parameters, options) =>
        client.acquirePortLease(parameters, options),
      { commandId: input.commandId },
    ),
  releasePortLease: (input: PortLeaseReleaseParameters) =>
    node.runValidatedNodeOperation(
      input,
      portLeaseReleaseParametersSchema,
      (client, parameters, options) =>
        client.releasePortLease(parameters, options),
      { commandId: input.commandId },
    ),
  renewPortLease: (input: PortLeaseRenewParameters) =>
    node.runValidatedNodeOperation(
      input,
      portLeaseRenewParametersSchema,
      (client, parameters, options) =>
        client.renewPortLease(parameters, options),
      { commandId: input.commandId },
    ),
});

// Extends the invocation-owned CliNodeDiscovery Effect layer and SDK boundary.
export const makePortLeaseClient = (node: CliNodeOperations) => ({
  ...mutationClient(node),
  listPortLeases: (input: PortLeaseListParameters) =>
    node.runValidatedNodeOperation(
      input,
      portLeaseListParametersSchema,
      (client, parameters, options) =>
        client.listPortLeases(parameters, options),
    ),
});
export type PortLeaseCliDependencies = ReturnType<typeof makePortLeaseClient>;
