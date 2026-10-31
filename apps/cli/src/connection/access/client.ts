import {
  type ConnectionGrantListParameters,
  connectionGrantListParametersSchema,
  type ConnectionGrantListResult,
  type ConnectionGrantSetConfirmParameters,
  connectionGrantSetConfirmParametersSchema,
  type ConnectionGrantSetConfirmResult,
  type ConnectionGrantSetPreviewParameters,
  connectionGrantSetPreviewParametersSchema,
  type ConnectionGrantSetPreviewResult,
  type ConnectionPoolListParameters,
  connectionPoolListParametersSchema,
  type ConnectionPoolListResult,
  type ConnectionPoolSetConfirmParameters,
  connectionPoolSetConfirmParametersSchema,
  type ConnectionPoolSetConfirmResult,
  type ConnectionPoolSetPreviewParameters,
  connectionPoolSetPreviewParametersSchema,
  type ConnectionPoolSetPreviewResult,
} from "@maiaos/sdk";

import type {
  CliNodeEffect,
  CliNodeOperations,
} from "../../local-node/index.js";

export type Operation<TInput, TResult> = (
  input: TInput,
) => CliNodeEffect<TResult>;

/** Which accounts a Workspace or Project may use: reads, and changes a person previews, then confirms. */
export type ConnectionAccessClient = {
  readonly confirmConnectionGrant: Operation<
    ConnectionGrantSetConfirmParameters,
    ConnectionGrantSetConfirmResult
  >;
  readonly confirmConnectionPool: Operation<
    ConnectionPoolSetConfirmParameters,
    ConnectionPoolSetConfirmResult
  >;
  readonly listConnectionGrants: Operation<
    ConnectionGrantListParameters,
    ConnectionGrantListResult
  >;
  readonly listConnectionPools: Operation<
    ConnectionPoolListParameters,
    ConnectionPoolListResult
  >;
  readonly previewConnectionGrant: Operation<
    ConnectionGrantSetPreviewParameters,
    ConnectionGrantSetPreviewResult
  >;
  readonly previewConnectionPool: Operation<
    ConnectionPoolSetPreviewParameters,
    ConnectionPoolSetPreviewResult
  >;
};

const reads = (node: CliNodeOperations) => ({
  listConnectionGrants: (input: ConnectionGrantListParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGrantListParametersSchema,
      (client, parameters, options) =>
        client.listConnectionGrants(parameters, options),
    ),
  listConnectionPools: (input: ConnectionPoolListParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionPoolListParametersSchema,
      (client, parameters, options) =>
        client.listConnectionPools(parameters, options),
    ),
});

const previews = (node: CliNodeOperations) => ({
  previewConnectionGrant: (input: ConnectionGrantSetPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGrantSetPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewConnectionGrant(parameters, options),
    ),
  previewConnectionPool: (input: ConnectionPoolSetPreviewParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionPoolSetPreviewParametersSchema,
      (client, parameters, options) =>
        client.previewConnectionPool(parameters, options),
    ),
});

/** A confirmation carries its command ID, so an unknown outcome names what to reconcile. */
const confirmations = (node: CliNodeOperations) => ({
  confirmConnectionGrant: (input: ConnectionGrantSetConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGrantSetConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmConnectionGrant(parameters, options),
      { commandId: input.commandId },
    ),
  confirmConnectionPool: (input: ConnectionPoolSetConfirmParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionPoolSetConfirmParametersSchema,
      (client, parameters, options) =>
        client.confirmConnectionPool(parameters, options),
      { commandId: input.commandId },
    ),
});

export const makeConnectionAccessClient = (
  node: CliNodeOperations,
): ConnectionAccessClient => ({
  ...confirmations(node),
  ...previews(node),
  ...reads(node),
});
