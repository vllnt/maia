import {
  type ConnectionGithubCreateParameters,
  connectionGithubCreateParametersSchema,
  type ConnectionGithubRevokeParameters,
  connectionGithubRevokeParametersSchema,
  type ConnectionGithubShowParameters,
  connectionGithubShowParametersSchema,
  type PrLinkParameters,
  prLinkParametersSchema,
  type PrStatusParameters,
  prStatusParametersSchema,
  type PrWatchParameters,
  prWatchParametersSchema,
} from "@maiaos/sdk";

import type { CliNodeOperations } from "../local-node/index.js";

const connectionClient = (node: CliNodeOperations) => ({
  createGithubConnection: (input: ConnectionGithubCreateParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubCreateParametersSchema,
      (client, parameters, options) =>
        client.createGithubConnection(parameters, options),
      { commandId: input.commandId },
    ),
  revokeGithubConnection: (input: ConnectionGithubRevokeParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubRevokeParametersSchema,
      (client, parameters, options) =>
        client.revokeGithubConnection(parameters, options),
      { commandId: input.commandId },
    ),
  showGithubConnections: (input: ConnectionGithubShowParameters) =>
    node.runValidatedNodeOperation(
      input,
      connectionGithubShowParametersSchema,
      (client, parameters, options) =>
        client.showGithubConnections(parameters, options),
    ),
});

const pullRequestClient = (node: CliNodeOperations) => ({
  linkPullRequest: (input: PrLinkParameters) =>
    node.runValidatedNodeOperation(
      input,
      prLinkParametersSchema,
      (client, parameters, options) =>
        client.linkPullRequest(parameters, options),
      { commandId: input.commandId },
    ),
  showPullRequestStatus: (input: PrStatusParameters) =>
    node.runValidatedNodeOperation(
      input,
      prStatusParametersSchema,
      (client, parameters, options) =>
        client.showPullRequestStatus(parameters, options),
    ),
  watchPullRequest: (input: PrWatchParameters) =>
    node.runValidatedNodeOperation(
      input,
      prWatchParametersSchema,
      (client, parameters, options) =>
        client.watchPullRequest(parameters, options),
      { commandId: input.commandId },
    ),
});

/**
 * GitHub through the public SDK: a Connection the operator creates, shows and
 * revokes, and a Session's pull request linked, read and watched. A change
 * carries its command ID, so an unknown outcome names what to reconcile.
 */
export const makeGithubCliClient = (node: CliNodeOperations) => ({
  ...connectionClient(node),
  ...pullRequestClient(node),
});

export type GithubCliDependencies = ReturnType<typeof makeGithubCliClient>;
